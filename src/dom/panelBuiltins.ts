// Browser implementations of the internal xfce4-panel plugins that have no
// earlier vibeOS counterpart: Launcher (plugins/launcher), Window Buttons
// (plugins/tasklist), Workspace Switcher (plugins/pager), Action Buttons
// (plugins/actions), plus Show Desktop and Separator instances. Every
// instance reads its own /plugins/plugin-N properties through Xfconf.
import { iconUrl } from './types';
import type { AppEntry, DesktopWindow } from './types';
import { applicationEntry, entryIcon, iconSrcset, launchEntry, onApplicationsChanged } from './appRegistry';
import { pluginProperty, setPluginProperty } from './xfceLayout';
import type { PanelWindowConfig } from './xfceLayout';
import type { PanelPopup, PanelMenuEntry } from './panelContextMenu';
import type { WorkspaceManager } from './workspaces';
import { sessionAction } from './sessionActions';
import type { SessionController } from './sessionActions';
import { mountSystrayApplets } from './systrayApplets';

const bindInstantActivate = (el: HTMLElement, handler: (event: Event) => void): void => {
	let handledByPointerDown = false;
	el.addEventListener('pointerdown', (event: PointerEvent) => {
		if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		handledByPointerDown = true;
		handler(event);
	});
	el.addEventListener('click', (event: MouseEvent) => {
		if (handledByPointerDown) {
			handledByPointerDown = false;
			if (event.detail > 0) {
				event.stopPropagation();
				return;
			}
		}
		handler(event);
	});
	el.addEventListener('pointercancel', () => {
		handledByPointerDown = false;
	});
};

export interface PanelPluginContext {
	id: number;
	root: HTMLElement;
	popup: PanelPopup;
	panel(): PanelWindowConfig | null;
	listWindows(): DesktopWindow[];
	workspaces: WorkspaceManager;
	menuEntries(): AppEntry[];
	openUrl(url: string): void;
	session: SessionController;
	showDesktop(): void;
	userName: string;
}
export interface PanelPluginInstance {
	element: HTMLElement;
	update(): void;
	destroy(): void;
}

const create = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text) node.textContent = text;
	return node;
};
// xfce_panel_plugin_get_icon_size () with XFCE_PANEL_PLUGIN_ICON_PADDING 4:
// the size of a plugin's icon in a panel of that config
export const panelIconSize = (config: PanelWindowConfig | null): number => {
	if (!config) return 16;
	if (config.iconSize) return config.iconSize;
	const width = config.size;
	if (width < 20) return 12;
	if (width < 28) return 16;
	if (width < 36) return 24;
	if (width < 42) return 32;
	return width - 4;
};
// an icon drawn at SIZE CSS pixels: with its larger files in srcset, the
// browser takes the one for that size and the device pixel ratio (the 44 px
// file for a 44 px launcher, the 88 px one at 2x) instead of scaling the
// 16 px file up. layoutPanel () sets sizes again when the panel resizes.
const image = (src: string, className = '', size = 16): HTMLImageElement => {
	const picture = create('img', className);
	const sources = iconSrcset(src);
	if (sources) {
		picture.sizes = `${size}px`;
		picture.srcset = sources;
	}
	picture.src = iconUrl(src);
	picture.alt = '';
	picture.draggable = false;
	return picture;
};
// libxfce4panel's orientation: only horizontal panels use horizontal plugins,
// except deskbar mode, whose plugins stay horizontal on a vertical panel.
const horizontalPlugins = (context: PanelPluginContext): boolean => (context.panel()?.mode ?? 0) !== 1;

// Application menu leaves become launcher items, the browser counterpart of
// the .desktop files a native launcher stores.
export const flattenApplications = (entries: AppEntry[]): AppEntry[] => {
	const result: AppEntry[] = [];
	const visit = (list: AppEntry[]): void => {
		for (const entry of list) {
			if (entry.separator) continue;
			if (entry.children?.length) visit(entry.children);
			else if (entry.action && !result.some((known) => (known.desktopId ?? known.label) === (entry.desktopId ?? entry.label)))
				result.push(entry);
		}
	};
	visit(entries);
	return result;
};
// launcher items of upstream's default layout that vibeOS provides under its
// own desktop file id when the XFCE program is not there (the lite build has
// no native xfce4-appfinder)
const launcherAliases: Readonly<Record<string, string>> = {
	'xfce4-appfinder.desktop': 'vibeos-app-finder.desktop',
};
export interface LauncherEntry {
	item: string;
	name: string;
	comment: string;
	icon: string;
	launch(): void;
	missing: boolean;
}
export const resolveLauncherItem = (
	item: string,
	context: Pick<PanelPluginContext, 'menuEntries' | 'openUrl'>
): LauncherEntry => {
	if (/^https?:\/\//i.test(item)) {
		let host = item;
		try {
			host = new URL(item).hostname;
		} catch {
			/* validated on write */
		}
		return {
			item,
			name: host,
			comment: item,
			icon: 'apps/16/internet-web-browser.png',
			launch: () => context.openUrl(item),
			missing: false,
		};
	}
	// a desktop file id (upstream's launcher items) from the applications folder
	if (item.endsWith('.desktop')) {
		const desktop = applicationEntry(item) ?? (launcherAliases[item] ? applicationEntry(launcherAliases[item]) : null);
		return {
			item,
			name: desktop?.name ?? item,
			comment: desktop?.comment || desktop?.genericName || '',
			icon: desktop ? entryIcon(desktop.icon) : 'categories/16/applications-system.png',
			launch: () => {
				if (desktop) void launchEntry(desktop);
			},
			missing: !desktop,
		};
	}
	const entry = flattenApplications(context.menuEntries()).find((candidate) => candidate.label === item);
	return {
		item,
		name: entry?.label ?? item,
		comment: entry?.description ?? entry?.genericName ?? '',
		icon: entry?.icon ?? 'categories/16/applications-system.png',
		launch: () => entry?.action?.(),
		missing: !entry,
	};
};

// plugins/launcher/launcher.c: the first item is the panel button, the arrow
// button opens a menu with the remaining items, and "move-first" promotes the
// last used menu item to the panel button.
export const createLauncherPlugin = (context: PanelPluginContext): PanelPluginInstance => {
	const element = create('div', 'vo-launcher');
	const button = create('button', 'vo-launcher-button');
	button.type = 'button';
	const arrow = create('button', 'vo-launcher-arrow');
	arrow.type = 'button';
	arrow.setAttribute('aria-label', 'Open launcher menu');
	arrow.setAttribute('aria-haspopup', 'menu');
	const items = (): string[] => [...pluginProperty<readonly string[]>(context.id, 'items')];
	const promote = (item: string): void => {
		if (!pluginProperty<boolean>(context.id, 'move-first')) return;
		const list = items();
		const index = list.indexOf(item);
		if (index <= 0) return;
		list.splice(index, 1);
		list.unshift(item);
		setPluginProperty(context.id, 'items', list);
	};
	const menu = (anchor: HTMLElement, skipFirst: boolean): void => {
		const entries: PanelMenuEntry[] = items()
			.slice(skipFirst ? 1 : 0)
			.map((item) => {
				const resolved = resolveLauncherItem(item, context);
				return {
					label: resolved.name,
					icon: resolved.icon,
					title: pluginProperty<boolean>(context.id, 'disable-tooltips') ? undefined : resolved.comment,
					disabled: resolved.missing,
					activate: () => {
						resolved.launch();
						promote(item);
					},
				};
			});
		if (entries.length) context.popup.show(entries, anchor);
	};
	const position = (): number => {
		const configured = pluginProperty<number>(context.id, 'arrow-position');
		if (configured !== 0) return configured;
		return horizontalPlugins(context) ? 3 : 4;
	};
	bindInstantActivate(button, (event) => {
		event.stopPropagation();
		const list = items();
		if (position() === 5 && list.length > 1) {
			menu(button, false);
			return;
		}
		if (!list.length) return;
		const first = resolveLauncherItem(list[0], context);
		if (!first.missing) first.launch();
	});
	bindInstantActivate(arrow, (event) => {
		event.stopPropagation();
		if (context.popup.isOpen()) context.popup.dismiss();
		else menu(arrow, true);
	});
	const update = (): void => {
		const list = items();
		const first = list.length ? resolveLauncherItem(list[0], context) : null;
		const tooltips = !pluginProperty<boolean>(context.id, 'disable-tooltips');
		const label = pluginProperty<boolean>(context.id, 'show-label');
		button.replaceChildren();
		if (label) button.append(create('span', 'vo-launcher-label', first?.name ?? 'No items'));
		else button.append(image(first?.icon ?? 'mimetypes/16/application-x-executable.png', '', panelIconSize(context.panel())));
		button.title = tooltips ? (first ? first.name + (first.comment ? '\n' + first.comment : '') : 'No items') : '';
		button.setAttribute('aria-label', first?.name ?? 'Empty launcher');
		const where = position();
		arrow.hidden = where === 5 || list.length < 2;
		arrow.textContent = { 1: '▴', 2: '◂', 3: '▸', 4: '▾' }[where] ?? '▾';
		element.dataset.arrow = String(where);
		element.replaceChildren(...(where === 1 || where === 2 ? [arrow, button] : [button, arrow]));
	};
	update();
	// launcher.c watches its desktop files: an item installed, removed or
	// provided later (the native session's files) shows up on the button
	const unsubscribe = onApplicationsChanged(update);
	return {
		element,
		update,
		destroy() {
			unsubscribe();
			element.remove();
		},
	};
};

const windowTitle = (win: DesktopWindow): string => win.element.getAttribute('aria-label') ?? 'Window';
const windowIcon = (win: DesktopWindow): string =>
	win.element.querySelector<HTMLImageElement>('.vo-title-icon')?.src ?? iconUrl('categories/16/applications-system.png');
const windowSerial = (win: DesktopWindow): number => Number(win.element.dataset.windowId?.replace(/\D+/g, '')) || 0;
const windowGroup = (win: DesktopWindow): string => win.element.dataset.appId || windowTitle(win);
const isMinimized = (win: DesktopWindow): boolean => win.element.hidden;
const isActive = (win: DesktopWindow): boolean =>
	!win.element.hidden &&
	win.element.classList.contains('vo-active') &&
	!win.element.classList.contains('vo-workspace-hidden');

// plugins/tasklist/tasklist-widget.c: one button per window, with grouping,
// sorting, filtering, wheel switching, middle click and wireframes.
export const createTasklistPlugin = (context: PanelPluginContext): PanelPluginInstance => {
	const element = create('div', 'vo-tasklist');
	element.setAttribute('role', 'toolbar');
	element.setAttribute('aria-label', 'Window Buttons');
	let wireframe: HTMLElement | null = null;
	const flag = (name: string): boolean => pluginProperty<boolean>(context.id, name);
	const hideWireframe = (): void => {
		wireframe?.remove();
		wireframe = null;
	};
	const showWireframe = (win: DesktopWindow): void => {
		hideWireframe();
		if (!flag('show-wireframes') || win.element.hidden) return;
		const rect = win.element.getBoundingClientRect();
		if (!rect.width) return;
		wireframe = create('div', 'vo-tasklist-wireframe');
		Object.assign(wireframe.style, {
			left: rect.left + 'px',
			top: rect.top + 'px',
			width: rect.width + 'px',
			height: rect.height + 'px',
		});
		context.root.append(wireframe);
	};
	const visibleWindows = (): DesktopWindow[] => {
		const workspaces = context.workspaces;
		let list = context.listWindows().filter((win) => win.element.isConnected);
		if (!flag('include-all-workspaces'))
			list = list.filter((win) => workspaces.workspaceOf(win.element) === workspaces.active());
		if (flag('show-only-minimized')) list = list.filter(isMinimized);
		const order = pluginProperty<number>(context.id, 'sort-order');
		const groups = new Map<string, number>();
		for (const win of [...list].sort((a, b) => windowSerial(a) - windowSerial(b)))
			if (!groups.has(windowGroup(win))) groups.set(windowGroup(win), groups.size);
		const compare: Record<number, (a: DesktopWindow, b: DesktopWindow) => number> = {
			0: (a, b) => windowSerial(a) - windowSerial(b),
			1: (a, b) => groups.get(windowGroup(a))! - groups.get(windowGroup(b))! || windowSerial(a) - windowSerial(b),
			2: (a, b) => windowTitle(a).localeCompare(windowTitle(b)),
			3: (a, b) =>
				groups.get(windowGroup(a))! - groups.get(windowGroup(b))! ||
				windowTitle(a).localeCompare(windowTitle(b)),
		};
		return compare[order] ? list.sort(compare[order]) : list;
	};
	const activate = (win: DesktopWindow): void => {
		if (isActive(win)) {
			win.minimize();
			return;
		}
		// "Restore minimized windows to current workspace" is the inverse of
		// upstream's switch-workspace-on-unminimize property.
		if (isMinimized(win) && !flag('switch-workspace-on-unminimize'))
			context.workspaces.moveTo(win.element, context.workspaces.active());
		win.focus();
	};
	const windowMenu = (win: DesktopWindow, anchor: HTMLElement): void => {
		const workspaces = context.workspaces;
		const entries: PanelMenuEntry[] = [
			{
				label: isMinimized(win) ? 'Unminimize' : 'Minimize',
				activate: () => (isMinimized(win) ? win.focus() : win.minimize()),
			},
			{
				label: win.isMaximized() ? 'Unmaximize' : 'Maximize',
				activate: () => {
					win.toggleMaximize();
				},
			},
			{
				label: (win.isFullscreen?.() ?? win.element.classList.contains('vo-xfwm-fullscreen')) ? 'Leave Fullscreen' : 'Fullscreen',
				activate: () => {
					win.toggleFullscreen?.();
				},
			},
		];
		if (workspaces.count() > 1)
			entries.push({
				label: 'Move to Another Workspace',
				submenu: Array.from({ length: workspaces.count() }, (_, index) => ({
					label: workspaces.name(index),
					disabled: workspaces.workspaceOf(win.element) === index,
					activate: () => workspaces.moveTo(win.element, index),
				})),
			});
		entries.push(
			{ separator: true },
			{ label: 'Close', icon: 'actions/16/gtk-cancel.png', activate: () => win.close() }
		);
		context.popup.show(entries, anchor);
	};
	interface TasklistButtonRec {
		btn: HTMLButtonElement;
		img: HTMLImageElement;
		labelEl: HTMLSpanElement | null;
		countEl: HTMLSpanElement | null;
		members: DesktopWindow[];
		windowId: string;
		appId: string;
		title: string;
		icon: string;
		iconSize: number;
		tooltip: string;
		active: boolean;
		minimized: boolean;
		count: string;
		showLabel: boolean;
	}
	const buttonRecords = new Map<string, TasklistButtonRec>();
	let handleEl: HTMLSpanElement | null = null;
	let lastFlat: boolean | null = null;
	let lastLabels: boolean | null = null;
	const createTaskButton = (key: string): TasklistButtonRec => {
		const btn = create('button', 'vo-tasklist-button');
		btn.type = 'button';
		const img = image('', '', panelIconSize(context.panel()));
		btn.append(img);
		const rec: TasklistButtonRec = {
			btn,
			img,
			labelEl: null,
			countEl: null,
			members: [],
			windowId: '',
			appId: '',
			title: '',
			icon: '',
			iconSize: panelIconSize(context.panel()),
			tooltip: '',
			active: false,
			minimized: false,
			count: '0',
			showLabel: false,
		};
		bindInstantActivate(btn, (event) => {
			event.stopPropagation();
			const members = rec.members;
			if (!members.length) return;
			if (members.length === 1) activate(members[0]);
			else
				context.popup.show(
					members.map((member) => ({
						label: windowTitle(member),
						icon: windowIcon(member),
						activate: () => activate(member),
					})),
					btn
				);
		});
		btn.addEventListener('auxclick', (event) => {
			if (event.button !== 1) return;
			event.preventDefault();
			const action = pluginProperty<number>(context.id, 'middle-click');
			for (const member of rec.members) {
				if (action === 1) member.close();
				else if (action === 2 && !isMinimized(member)) member.minimize();
			}
		});
		btn.addEventListener('contextmenu', (event) => {
			event.preventDefault();
			event.stopPropagation();
			const win = rec.members[0];
			if (win) windowMenu(win, btn);
		});
		btn.addEventListener('pointerenter', () => {
			const win = rec.members[0];
			if (win) showWireframe(win);
		});
		btn.addEventListener('pointerleave', hideWireframe);
		buttonRecords.set(key, rec);
		return rec;
	};
	const update = (): void => {
		const labels = flag('show-labels') && horizontalPlugins(context);
		const tooltips = flag('show-tooltips');
		const flat = flag('flat-buttons');
		if (lastFlat !== flat) {
			lastFlat = flat;
			element.classList.toggle('vo-tasklist-flat', flat);
		}
		if (lastLabels !== labels) {
			lastLabels = labels;
			element.classList.toggle('vo-tasklist-labels', labels);
		}
		const wantHandle = flag('show-handle');
		if (wantHandle && !handleEl) {
			handleEl = create('span', 'vo-tasklist-handle');
			handleEl.setAttribute('aria-hidden', 'true');
		} else if (!wantHandle && handleEl) {
			handleEl.remove();
			handleEl = null;
		}
		const windows = visibleWindows();
		const grouping = flag('grouping');
		const grouped = new Map<string, DesktopWindow[]>();
		for (const win of windows) {
			const key = grouping ? windowGroup(win) : (win.element.dataset.windowId ?? windowTitle(win));
			let list = grouped.get(key);
			if (!list) {
				list = [];
				grouped.set(key, list);
			}
			list.push(win);
		}
		for (const [key, rec] of buttonRecords) {
			if (!grouped.has(key)) {
				rec.btn.remove();
				buttonRecords.delete(key);
			}
		}
		const iconSize = panelIconSize(context.panel());
		const orderedNodes: HTMLElement[] = [];
		if (handleEl) orderedNodes.push(handleEl);
		for (const [key, members] of grouped) {
			const win = members[0];
			let rec = buttonRecords.get(key);
			if (!rec) rec = createTaskButton(key);
			rec.members = members;
			const windowId = win.element.dataset.windowId ?? '';
			const appId = windowGroup(win);
			const countStr = String(members.length);
			const active = members.some(isActive);
			const minimized = members.every(isMinimized);
			const title = members.length > 1 ? appId : windowTitle(win);
			const labelText = minimized ? '[' + title + ']' : title;
			const icon = windowIcon(win);
			const tooltip = tooltips ? members.map(windowTitle).join('\n') : '';

			if (rec.windowId !== windowId) {
				rec.windowId = windowId;
				rec.btn.dataset.windowId = windowId;
			}
			if (rec.appId !== appId) {
				rec.appId = appId;
				rec.btn.dataset.appId = appId;
			}
			if (rec.count !== countStr) {
				rec.count = countStr;
				rec.btn.dataset.count = countStr;
			}
			if (rec.active !== active) {
				rec.active = active;
				rec.btn.classList.toggle('vo-active', active);
				rec.btn.setAttribute('aria-pressed', String(active));
			}
			if (rec.minimized !== minimized) {
				rec.minimized = minimized;
				rec.btn.classList.toggle('vo-minimized', minimized);
			}
			if (rec.icon !== icon) {
				rec.icon = icon;
				rec.img.src = icon;
			}
			if (rec.iconSize !== iconSize) {
				rec.iconSize = iconSize;
				rec.img.width = iconSize;
				rec.img.height = iconSize;
			}
			if (labels) {
				if (!rec.labelEl) {
					rec.labelEl = create('span', 'vo-tasklist-label', labelText);
					if (rec.countEl) rec.btn.insertBefore(rec.labelEl, rec.countEl);
					else rec.btn.append(rec.labelEl);
				} else if (rec.labelEl.textContent !== labelText) {
					rec.labelEl.textContent = labelText;
				}
				rec.showLabel = true;
			} else if (rec.labelEl) {
				rec.labelEl.remove();
				rec.labelEl = null;
				rec.showLabel = false;
			}
			if (members.length > 1) {
				if (!rec.countEl) {
					rec.countEl = create('span', 'vo-tasklist-count', countStr);
					rec.btn.append(rec.countEl);
				} else if (rec.countEl.textContent !== countStr) {
					rec.countEl.textContent = countStr;
				}
			} else if (rec.countEl) {
				rec.countEl.remove();
				rec.countEl = null;
			}
			if (rec.tooltip !== tooltip) {
				rec.tooltip = tooltip;
				if (tooltip) rec.btn.title = tooltip;
				else rec.btn.removeAttribute('title');
			}
			if (rec.title !== title) {
				rec.title = title;
				rec.btn.setAttribute('aria-label', title);
			}
			orderedNodes.push(rec.btn);
		}
		for (let i = 0; i < orderedNodes.length; i++) {
			const node = orderedNodes[i];
			const current = element.children[i];
			if (current !== node) {
				element.insertBefore(node, current ?? null);
			}
		}
	};
	element.addEventListener('wheel', (event) => {
		if (!flag('window-scrolling')) return;
		const windows = visibleWindows().filter((win) => !isMinimized(win));
		if (!windows.length) return;
		event.preventDefault();
		const current = windows.findIndex(isActive);
		let next = current + (event.deltaY > 0 ? 1 : -1);
		if (next < 0 || next >= windows.length) {
			if (!flag('wrap-windows')) return;
			next = (next + windows.length) % windows.length;
		}
		windows[next].focus();
	});
	const unsubscribe = context.workspaces.subscribe(update);
	update();
	return {
		element,
		update,
		destroy() {
			unsubscribe();
			hideWireframe();
			element.remove();
		},
	};
};

// plugins/pager: miniature view or workspace buttons, mouse wheel switching.
export const createPagerPlugin = (context: PanelPluginContext): PanelPluginInstance => {
	const element = create('div', 'vo-pager');
	element.setAttribute('role', 'radiogroup');
	element.setAttribute('aria-label', 'Workspace Switcher');
	const flag = (name: string): boolean => pluginProperty<boolean>(context.id, name);
	const pixels = (value: string): number => Number.parseFloat(value) || 0;
	let wsButtons: HTMLButtonElement[] = [];
	let wsWinMaps: Map<HTMLElement, HTMLSpanElement>[] = [];
	let lastMiniature: boolean | null = null;
	const update = (): void => {
		const workspaces = context.workspaces;
		const count = workspaces.count();
		const rows = Math.max(1, Math.min(pluginProperty<number>(context.id, 'rows'), count));
		const columns = Math.ceil(count / rows);
		const horizontal = horizontalPlugins(context);
		const miniature = flag('miniature-view');
		element.classList.toggle('vo-pager-miniature', miniature);
		// Rows stack along the panel thickness, as in pager.c.
		const colsCss = horizontal ? 'repeat(' + columns + ', auto)' : 'repeat(' + rows + ', auto)';
		if (element.style.gridTemplateColumns !== colsCss) element.style.gridTemplateColumns = colsCss;
		const rebuildButtons = wsButtons.length !== count || lastMiniature !== miniature;
		lastMiniature = miniature;
		if (rebuildButtons) {
			wsButtons = [];
			wsWinMaps = [];
			const children: HTMLElement[] = [];
			for (let index = 0; index < count; index++) {
				const button = create('button', 'vo-pager-workspace');
				button.type = 'button';
				button.setAttribute('role', 'radio');
				button.dataset.workspace = String(index);
				bindInstantActivate(button, (event) => {
					event.stopPropagation();
					workspaces.activate(index);
				});
				wsButtons.push(button);
				wsWinMaps.push(new Map());
				children.push(button);
			}
			element.replaceChildren(...children);
		}
		const activeWs = workspaces.active();
		const ratio = miniature ? String(innerWidth / Math.max(1, innerHeight)) : '';
		const numbering = !miniature && flag('numbering');
		const allWindows = miniature ? workspaces.windows() : [];
		for (let index = 0; index < count; index++) {
			const button = wsButtons[index];
			const isActive = index === activeWs;
			const checkedStr = String(isActive);
			if (button.getAttribute('aria-checked') !== checkedStr) button.setAttribute('aria-checked', checkedStr);
			const wsName = workspaces.name(index);
			if (button.title !== wsName) button.title = wsName;
			button.classList.toggle('vo-active', isActive);
			if (miniature) {
				if (button.style.aspectRatio !== ratio) button.style.aspectRatio = ratio;
				const winMap = wsWinMaps[index];
				const live = new Set<HTMLElement>();
				for (const win of allWindows) {
					if (win.hidden || workspaces.workspaceOf(win) !== index) continue;
					live.add(win);
					let mini = winMap.get(win);
					if (!mini) {
						mini = create('span', 'vo-pager-window');
						winMap.set(win, mini);
						button.append(mini);
					}
					mini.classList.toggle('vo-active', win.classList.contains('vo-active'));
					const left = (pixels(win.style.left) / innerWidth) * 100 + '%';
					const top = (pixels(win.style.top) / innerHeight) * 100 + '%';
					const width = (pixels(win.style.width) / innerWidth) * 100 + '%';
					const height = (pixels(win.style.height) / innerHeight) * 100 + '%';
					if (mini.style.left !== left) mini.style.left = left;
					if (mini.style.top !== top) mini.style.top = top;
					if (mini.style.width !== width) mini.style.width = width;
					if (mini.style.height !== height) mini.style.height = height;
				}
				for (const [win, mini] of winMap) {
					if (live.has(win)) continue;
					mini.remove();
					winMap.delete(win);
				}
			} else {
				const text = numbering ? index + 1 + ' - ' + wsName : wsName;
				if (button.textContent !== text) button.textContent = text;
			}
		}
	};
	element.addEventListener('wheel', (event) => {
		if (!flag('workspace-scrolling')) return;
		event.preventDefault();
		const workspaces = context.workspaces;
		let next = workspaces.active() + (event.deltaY > 0 ? 1 : -1);
		if (next < 0 || next >= workspaces.count()) {
			if (!flag('wrap-workspaces')) return;
			next = (next + workspaces.count()) % workspaces.count();
		}
		workspaces.activate(next);
	});
	const unsubscribe = context.workspaces.subscribe(update);
	update();
	return {
		element,
		update,
		destroy() {
			unsubscribe();
			element.remove();
		},
	};
};

// plugins/actions/actions.c: individual action buttons or a session menu.
export const createActionsPlugin = (context: PanelPluginContext): PanelPluginInstance => {
	const element = create('div', 'vo-actions');
	const visible = (): string[] =>
		pluginProperty<readonly string[]>(context.id, 'items')
			.filter((item) => item.startsWith('+'))
			.map((item) => item.slice(1))
			.filter((name) => sessionAction(name)?.available);
	const confirm = (): boolean => pluginProperty<boolean>(context.id, 'ask-confirmation');
	const title = (): string => {
		switch (pluginProperty<number>(context.id, 'button-title')) {
			case 1:
				return context.userName;
			case 2:
				return '1000';
			case 3:
				return pluginProperty<string>(context.id, 'custom-title') || 'Session Menu';
		}
		return 'vibeOS User';
	};
	const update = (): void => {
		const names = visible();
		const children: HTMLElement[] = [];
		if (pluginProperty<number>(context.id, 'appearance') === 1) {
			const button = create('button', 'vo-actions-menu');
			button.type = 'button';
			button.setAttribute('aria-haspopup', 'menu');
			button.append(create('span', '', title()));
			bindInstantActivate(button, (event) => {
				event.stopPropagation();
				context.popup.show(
					names.map((name) => {
						if (name === 'separator') return { separator: true };
						const entry = sessionAction(name)!;
						return {
							label: entry.displayName,
							icon: entry.icon,
							activate: () => context.session.run(name, confirm()),
						};
					}),
					button
				);
			});
			children.push(button);
		} else {
			for (const name of names) {
				if (name === 'separator') {
					children.push(create('span', 'vo-actions-separator'));
					continue;
				}
				const entry = sessionAction(name)!;
				const button = create('button', 'vo-actions-button');
				button.type = 'button';
				button.dataset.action = name;
				button.title = entry.displayName;
				button.setAttribute('aria-label', entry.displayName);
				button.append(image(entry.icon, '', panelIconSize(context.panel())));
				bindInstantActivate(button, (event) => {
					event.stopPropagation();
					context.session.run(name, confirm());
				});
				children.push(button);
			}
		}
		element.replaceChildren(...children);
	};
	update();
	return { element, update, destroy: () => element.remove() };
};

// plugins/showdesktop/showdesktop.c with show-on-hover and show-tooltip.
export const createShowDesktopPlugin = (context: PanelPluginContext): PanelPluginInstance => {
	const element = create('button', 'vo-panel-show-desktop');
	element.type = 'button';
	element.setAttribute('aria-label', 'Show Desktop');
	// showdesktop.c's icon, org.xfce.panel.showdesktop, from xfce4-panel's own icons
	element.append(image('/icons/xfce4-panel/16/org.xfce.panel.showdesktop.png', '', panelIconSize(context.panel())));
	let hovered = false;
	bindInstantActivate(element, (event) => {
		event.stopPropagation();
		if (hovered) {
			hovered = false;
			return;
		}
		context.showDesktop();
	});
	element.addEventListener('pointerenter', () => {
		if (!pluginProperty<boolean>(context.id, 'show-on-hover')) return;
		hovered = true;
		context.showDesktop();
	});
	element.addEventListener('pointerleave', () => {
		if (!hovered) return;
		hovered = false;
		context.showDesktop();
	});
	const update = (): void => {
		element.title = pluginProperty<boolean>(context.id, 'show-tooltip') ? 'Show Desktop' : '';
	};
	update();
	return { element, update, destroy: () => element.remove() };
};

// plugins/separator/separator.c: transparent, line, handle or dots, expand.
export const createSeparatorPlugin = (context: PanelPluginContext): PanelPluginInstance => {
	const element = create('div', 'vo-panel-separator');
	element.setAttribute('role', 'separator');
	element.setAttribute('aria-label', 'Panel separator');
	const update = (): void => {
		element.dataset.style =
			['transparent', 'separator', 'handle', 'dots'][pluginProperty<number>(context.id, 'style')] ?? 'separator';
		element.classList.toggle('vo-panel-expand', pluginProperty<boolean>(context.id, 'expand'));
	};
	update();
	return { element, update, destroy: () => element.remove() };
};

// plugins/systray: the Status Tray notification area with built-in network,
// audio volume and notification center / Do Not Disturb indicators.
export const createSystrayPlugin = (context: PanelPluginContext): PanelPluginInstance => {
	const element = create('div', 'vo-systray');
	element.setAttribute('role', 'group');
	element.setAttribute('aria-label', 'Notification Area');
	const unmount = mountSystrayApplets(element);
	const update = (): void => {
		element.classList.toggle('vo-systray-square', pluginProperty<boolean>(context.id, 'square-icons'));
	};
	update();
	return {
		element,
		update,
		destroy() {
			unmount();
			element.remove();
		},
	};
};
