// Browser adaptation of xfce4-panel's PanelApplication: every id in /panels
// is a panel window with its own /panels/panel-N properties, and every id in
// its plugin-ids array is a plugin instance whose type is /plugins/plugin-N.
// Geometry follows panel/panel-window.c (snap positions, length, struts,
// autohide, handles); plugin management follows panel-application.c.
import { xfconf, panelPluginTypes, panelWindowDefaults } from './xfconf';
import type { PanelPluginTypeName, XfconfAtom } from './xfconf';
import { createDirectoryMenu } from './directoryMenu';
import { createMouseLockDomButton } from './pointerLockCursor';
import { attachClockCalendar } from './clockCalendar';
import {
	formatPanelPosition,
	panelHideEdge,
	panelIds,
	panelAutohideNames,
	panelModeNames,
	panelRect,
	panelBorders,
	panelSnapEdge,
	readPanelWindow,
	setPanelEdge,
	snap,
} from './xfceLayout';
import type { PanelRect } from './xfceLayout';
import {
	createActionsPlugin,
	createLauncherPlugin,
	createPagerPlugin,
	createSeparatorPlugin,
	createShowDesktopPlugin,
	createSystrayPlugin,
	createTasklistPlugin,
	panelIconSize,
} from './panelBuiltins';
import type { PanelPluginContext, PanelPluginInstance } from './panelBuiltins';
import type { PanelPopup } from './panelContextMenu';
import type { WorkspaceManager } from './workspaces';
import type { SessionController } from './sessionActions';
import { iconUrl } from './types';
import type { AppEntry, DesktopWindow } from './types';
import './panelPlugins.css';

export type PanelPluginType = PanelPluginTypeName;
export interface PanelPluginInfo {
	name: string;
	comment: string;
	icon: string;
	unique: boolean;
	configurable: boolean;
}
// Names and comments from each plugin's .desktop.in.in file.
export const panelPluginInfo: Readonly<Record<PanelPluginTypeName, PanelPluginInfo>> = {
	applicationsmenu: {
		name: 'Applications Menu',
		comment: 'Show a menu containing categories of installed applications',
		icon: 'applications-button.png',
		unique: true,
		configurable: true,
	},
	actions: {
		name: 'Action Buttons',
		comment: 'Log out, lock or other system actions',
		icon: 'actions/16/system-log-out.png',
		unique: false,
		configurable: true,
	},
	clock: {
		name: 'Clock',
		comment: 'What time is it?',
		icon: 'apps/16/office-calendar.png',
		unique: true,
		configurable: false,
	},
	directorymenu: {
		name: 'Directory Menu',
		comment: 'Show a directory tree in a menu',
		icon: 'places/16/folder.png',
		unique: true,
		configurable: true,
	},
	docklike: {
		name: 'Docklike Taskbar',
		comment: 'A modern, minimalist taskbar for Xfce',
		icon: 'apps/16/cs-windows.png',
		unique: true,
		configurable: true,
	},
	launcher: {
		name: 'Launcher',
		comment: 'Program launcher with optional menu',
		icon: 'mimetypes/16/application-x-executable.png',
		unique: false,
		configurable: true,
	},
	separator: {
		name: 'Separator',
		comment: 'Adds a separator or space between panel items',
		icon: 'actions/16/format-justify-fill.png',
		unique: false,
		configurable: true,
	},
	showdesktop: {
		name: 'Show Desktop',
		comment: 'Hide all windows and show the desktop',
		icon: 'places/16/user-desktop.png',
		unique: false,
		configurable: true,
	},
	tasklist: {
		name: 'Window Buttons',
		comment: 'Switch between open windows using buttons',
		icon: 'apps/16/preferences-system-windows.png',
		unique: false,
		configurable: true,
	},
	systray: {
		name: 'Status Tray Plugin',
		comment: 'Provides status notifier items (application indicators) and legacy systray items',
		icon: 'status/16/xfce4-notifyd.png',
		unique: true,
		configurable: true,
	},
	pager: {
		name: 'Workspace Switcher',
		comment: 'Switch between virtual desktops',
		icon: 'apps/16/cs-screen.png',
		unique: false,
		configurable: true,
	},
};

export interface PanelPluginItem {
	id: number;
	type: PanelPluginTypeName;
	panel: number;
	title: string;
	removable: boolean;
}
export interface PanelManager {
	panels(): readonly number[];
	panelElement(id: number): HTMLElement | null;
	panelRect(id: number): PanelRect | null;
	addPanel(): number;
	removePanel(id: number): void;
	items(panel: number): PanelPluginItem[];
	item(plugin: number): PanelPluginItem | null;
	pluginElement(plugin: number): HTMLElement | null;
	canAdd(type: PanelPluginTypeName): boolean;
	addPlugin(panel: number, type: PanelPluginTypeName, index?: number): number | null;
	removePlugin(plugin: number): void;
	movePlugin(plugin: number, offset: number): void;
	placePlugin(plugin: number, panel: number, index: number): void;
	beginMove(plugin: number): void;
	updateOcclusion(): void;
	layout(): void;
	// Compatibility view of panel-0 for DesktopAPI.panel.plugins.
	list(): Array<{ id: string; type: string; title: string; removable: boolean }>;
}

interface PanelPluginsOptions {
	root: HTMLElement;
	panel: HTMLElement;
	applications: HTMLElement;
	tasks: HTMLElement;
	clock: HTMLElement;
	// the embedding host's button back to its own view (src/dom/embed.ts): right after the
	// applications menu, on whichever panel shows it, else first on the first panel
	leave?: HTMLElement;
	windowsLayer: HTMLElement;
	popup: PanelPopup;
	workspaces: WorkspaceManager;
	session: SessionController;
	userName: string;
	showDesktop(): void;
	openFolder(path: string): void;
	openFile(path: string): void;
	openTerminal(path: string): void;
	listWindows(): DesktopWindow[];
	menuEntries(): AppEntry[];
	openUrl(url: string): void;
	onChange?(): void;
}

const channel = 'xfce4-panel';
const legacyStorageKey = 'vibeos.panel.plugins.v1';
// upstream SNAP_DISTANCE and DEFAULT_AUTOHIDE_SIZE
const snapDistance = 10;
const isPluginType = (value: unknown): value is PanelPluginTypeName =>
	(panelPluginTypes as readonly unknown[]).includes(value);
export const pluginType = (id: number): PanelPluginTypeName | null => {
	const value = xfconf.getProperty(channel, `/plugins/plugin-${id}`);
	return isPluginType(value) ? value : null;
};
const panelPath = (id: number, key: string): `/panels/panel-${number}/position` =>
	`/panels/panel-${id}/${key}` as `/panels/panel-${number}/position`;

// Older vibeOS builds kept one ordered list in vibeos.panel.plugins.v1, a
// layout around the Docklike taskbar. Like the Xfconf layouts of that time
// (xfconf.ts resetOldPanelLayout) it gives way to upstream's default layout.
const migrateLegacyItems = (): void => {
	try {
		localStorage.removeItem(legacyStorageKey);
	} catch {
		/* storage unavailable */
	}
};

let current: PanelManager | null = null;
export const getPanelManager = (): PanelManager | null => current;

export const createPanelPlugins = (options: PanelPluginsOptions): PanelManager => {
	migrateLegacyItems();
	// the desktop's own panel element is the first listed panel (panel-1 in
	// upstream's default layout); the others are created as they are listed
	const panels = new Map<number, HTMLElement>([[panelIds()[0] ?? 0, options.panel]]);
	const rects = new Map<number, PanelRect>();
	const instances = new Map<number, { type: PanelPluginTypeName; instance: PanelPluginInstance }>();
	const directoryMenu = createDirectoryMenu({
		root: options.root,
		openFolder: options.openFolder,
		openFile: options.openFile,
		openTerminal: options.openTerminal,
	});
	attachClockCalendar(options.clock);
	const singletons: Partial<Record<PanelPluginTypeName, HTMLElement>> = {
		applicationsmenu: options.applications,
		docklike: options.tasks,
		clock: options.clock,
		directorymenu: directoryMenu.button,
	};
	const view = (): { width: number; height: number } => ({ width: innerWidth, height: innerHeight });
	const panelElement = (id: number): HTMLElement => {
		let element = panels.get(id);
		if (element) return element;
		element = document.createElement('header');
		element.className = 'vo-panel';
		panels.set(id, element);
		const last = [...panels.values()].filter((node) => node.isConnected).at(-1) ?? options.panel;
		last.after(element);
		return element;
	};
	const contextFor = (id: number): PanelPluginContext => ({
		id,
		root: options.root,
		popup: options.popup,
		panel: () => {
			const owner = panelIds().find((panel) => readPanelWindow(panel).pluginIds.includes(id));
			return owner === undefined ? null : readPanelWindow(owner);
		},
		listWindows: options.listWindows,
		workspaces: options.workspaces,
		menuEntries: options.menuEntries,
		openUrl: options.openUrl,
		session: options.session,
		showDesktop: options.showDesktop,
		userName: options.userName,
	});
	const instantiate = (id: number, type: PanelPluginTypeName): PanelPluginInstance => {
		const fixed = singletons[type];
		if (fixed) return { element: fixed, update: () => {}, destroy: () => fixed.remove() };
		const context = contextFor(id);
		switch (type) {
			case 'launcher':
				return createLauncherPlugin(context);
			case 'tasklist':
				return createTasklistPlugin(context);
			case 'pager':
				return createPagerPlugin(context);
			case 'actions':
				return createActionsPlugin(context);
			case 'showdesktop':
				return createShowDesktopPlugin(context);
			case 'systray':
				return createSystrayPlugin(context);
			default:
				return createSeparatorPlugin(context);
		}
	};
	const handles = new Map<number, [HTMLButtonElement, HTMLButtonElement]>();
	const mouseLockButtons = new Map<number, { element: HTMLButtonElement; destroy: () => void }>();
	const handlesFor = (id: number): [HTMLButtonElement, HTMLButtonElement] => {
		let pair = handles.get(id);
		if (!pair) {
			pair = [createHandle(id, 'start'), createHandle(id, 'end')];
			handles.set(id, pair);
		}
		return pair;
	};
	// Every panel lists its plugins in plugin-ids order. A plugin id listed
	// twice, an unknown type or a second instance of a unique plugin is skipped.
	const render = (): void => {
		const ids = panelIds();
		const placed = new Set<number>();
		const usedSingletons = new Set<PanelPluginTypeName>();
		let leavePlaced = false;
		for (const [id, element] of panels) {
			if (ids.includes(id)) continue;
			if (element === options.panel) {
				element.hidden = true;
				element.replaceChildren();
			} else {
				element.remove();
				panels.delete(id);
				handles.delete(id);
				rects.delete(id);
			}
		}
		for (const id of ids) {
			const element = panelElement(id);
			element.hidden = false;
			element.dataset.panelId = String(id);
			element.setAttribute('aria-label', 'Panel ' + id);
			const config = readPanelWindow(id);
			const children: HTMLElement[] = [];
			for (const plugin of config.pluginIds) {
				const type = pluginType(plugin);
				if (!type || placed.has(plugin) || (singletons[type] && usedSingletons.has(type))) continue;
				placed.add(plugin);
				if (singletons[type]) usedSingletons.add(type);
				let entry = instances.get(plugin);
				if (entry && entry.type !== type) {
					entry.instance.destroy();
					entry = undefined;
				}
				if (!entry) {
					entry = { type, instance: instantiate(plugin, type) };
					instances.set(plugin, entry);
				} else entry.instance.update();
				const node = entry.instance.element;
				node.dataset.pluginId = 'plugin-' + plugin;
				node.dataset.pluginType = type;
				node.classList.add('vo-panel-plugin');
				children.push(node);
				if (type === 'applicationsmenu' && options.leave) {
					children.push(options.leave);
					leavePlaced = true;
				}
				if (type === 'pager') {
					let lockBtn = mouseLockButtons.get(plugin);
					if (!lockBtn) {
						lockBtn = createMouseLockDomButton();
						mouseLockButtons.set(plugin, lockBtn);
					}
					children.push(lockBtn.element);
				}
			}
			const [start, end] = handlesFor(id);
			element.replaceChildren(...(config.locked ? children : [start, ...children, end]));
		}
		if (options.leave && !leavePlaced) {
			const first = ids.length ? panels.get(ids[0]) : undefined;
			if (first) first.insertBefore(options.leave, first.querySelector('.vo-panel-plugin'));
			else options.leave.remove();
		}
		for (const [plugin, entry] of instances) {
			if (placed.has(plugin)) continue;
			if (entry.type === 'directorymenu') directoryMenu.dismiss();
			entry.instance.destroy();
			instances.delete(plugin);
		}
		for (const [plugin, lockBtn] of mouseLockButtons) {
			if (placed.has(plugin) && instances.get(plugin)?.type === 'pager') continue;
			lockBtn.destroy();
			mouseLockButtons.delete(plugin);
		}
		layout();
		options.onChange?.();
	};
	const layoutPanel = (id: number): void => {
		const element = panels.get(id);
		if (!element || element.hidden) return;
		const config = readPanelWindow(id);
		const horizontal = config.horizontal;
		element.dataset.mode = panelModeNames[config.mode] ?? 'horizontal';
		element.dataset.locked = String(config.locked);
		element.dataset.autohide = panelAutohideNames[config.autohide] ?? 'never';
		element.dataset.keepBelow = String(config.keepBelow);
		element.style.setProperty('--vo-panel-row-size', config.size + 'px');
		element.style.setProperty('--vo-panel-rows', String(config.nrows));
		const iconSize = panelIconSize(config);
		element.style.setProperty('--vo-panel-icon-size', iconSize + 'px');
		// the icons with larger files (panelBuiltins image ()) take the file for this size
		for (const icon of element.querySelectorAll<HTMLImageElement>('img[srcset]'))
			if (icon.sizes !== iconSize + 'px') icon.sizes = iconSize + 'px';
		element.style.setProperty('--vo-panel-enter-opacity', String(config.enterOpacity / 100));
		element.style.setProperty('--vo-panel-leave-opacity', String(config.leaveOpacity / 100));
		if (config.backgroundStyle === 1) {
			element.style.background = config.backgroundRgba;
		} else if (config.backgroundStyle === 2 && config.backgroundImage) {
			element.style.background = 'url("' + iconUrl(config.backgroundImage).replace(/["\\]/g, '') + '") repeat';
		} else element.style.removeProperty('background');
		// Measure the plugins' requested length for "Automatically increase the length".
		let natural = 0;
		if (config.lengthAdjust) {
			const axis = horizontal ? 'width' : 'height';
			element.style.setProperty(axis, 'max-content');
			const box = element.getBoundingClientRect();
			natural = Math.ceil(horizontal ? box.width : box.height);
		}
		const rect = panelRect(config, view(), natural);
		rects.set(id, rect);
		element.style.left = rect.x + 'px';
		element.style.top = rect.y + 'px';
		element.style.width = rect.width + 'px';
		element.style.height = rect.height + 'px';
		const borders = panelBorders(config);
		element.dataset.borders = (['top', 'right', 'bottom', 'left'] as const).filter((side) => borders[side]).join(' ');
		element.dataset.edge = panelSnapEdge(config);
		element.dataset.hideEdge = panelHideEdge(config, rect, view());
	};
	const layout = (): void => {
		for (const id of panelIds()) layoutPanel(id);
		updateOcclusion();
	};
	// AUTOHIDE_BEHAVIOR_INTELLIGENTLY: hide when a visible window overlaps the
	// panel's unhidden area, measured from layout rather than the transform.
	const updateOcclusion = (): void => {
		const nativeShell = options.root.dataset.nativeShell;
		if (nativeShell === 'native' || nativeShell === 'booting' || nativeShell === 'starting') return;
		const anyIntelligent = [...panels.values()].some(
			(element) => !element.hidden && element.dataset.autohide === 'intelligently'
		);
		const windows = anyIntelligent
			? [...options.windowsLayer.querySelectorAll<HTMLElement>(':scope > .vo-window:not([hidden])')]
					.map((element) => element.getBoundingClientRect())
					.filter((bounds) => bounds.width > 0 && bounds.height > 0)
			: [];
		for (const [id, element] of panels) {
			const rect = rects.get(id);
			const covered =
				anyIntelligent &&
				!!rect &&
				!element.hidden &&
				element.dataset.autohide === 'intelligently' &&
				windows.some(
					(bounds) =>
						bounds.right > rect.x + 1 &&
						bounds.left < rect.x + rect.width - 1 &&
						bounds.bottom > rect.y + 1 &&
						bounds.top < rect.y + rect.height - 1
				);
			const nextOccluded = String(covered);
			if (element.dataset.occluded !== nextOccluded) element.dataset.occluded = nextOccluded;
			if (id === panelIds()[0] && options.root.dataset.xfcePanelOccluded !== nextOccluded) {
				options.root.dataset.xfcePanelOccluded = nextOccluded;
			}
		}
	};
	// panel_window_snap_edge_gravity() and panel_window_snap_position()
	const gravity = (value: number, start: number, end: number): number => {
		if (value >= start && value <= start + snapDistance) return 1;
		if (value <= end && value >= end - snapDistance) return 3;
		const center = start + (end - start) / 2;
		if (value >= center - 10 && value <= center + snapDistance) return 2;
		return 0;
	};
	const snapFor = (rect: PanelRect): number => {
		const horizontal = gravity(rect.x, 0, innerWidth - rect.width);
		const vertical = gravity(rect.y, 0, innerHeight - rect.height);
		if (horizontal === 1) return snap.w + vertical;
		if (horizontal === 3) return snap.e + vertical;
		if (horizontal === 2 && vertical === 1) return snap.nc;
		if (horizontal === 2 && vertical === 3) return snap.sc;
		if (horizontal === 0 && vertical === 1) return snap.n;
		if (horizontal === 0 && vertical === 3) return snap.s;
		return snap.none;
	};
	// Handles at both panel ends move an unlocked panel, as in panel-window.c.
	function createHandle(id: number, side: 'start' | 'end'): HTMLButtonElement {
		const handle = document.createElement('button');
		handle.type = 'button';
		handle.className = 'vo-panel-move-handle';
		handle.dataset.edge = side;
		handle.title = 'Drag to move the panel';
		handle.setAttribute('aria-label', 'Move panel ' + id + ' (arrow keys attach it to a screen edge)');
		handle.addEventListener('keydown', (event) => {
			const edge = { ArrowUp: 'top', ArrowDown: 'bottom', ArrowLeft: 'left', ArrowRight: 'right' }[event.key] as
				'top' | 'bottom' | 'left' | 'right' | undefined;
			if (!edge || readPanelWindow(id).locked) return;
			event.preventDefault();
			event.stopPropagation();
			setPanelEdge(id, edge);
		});
		handle.addEventListener('pointerdown', (event) => {
			const element = panels.get(id);
			const start = rects.get(id);
			if (event.button !== 0 || !element || !start || readPanelWindow(id).locked) return;
			event.preventDefault();
			event.stopPropagation();
			const pointerId = event.pointerId;
			const startX = event.clientX;
			const startY = event.clientY;
			let rect = start;
			let dragging = false;
			try {
				handle.setPointerCapture(pointerId);
			} catch {
				// A synthetic pointer event might not have an active pointer.
			}
			const onMove = (current: PointerEvent): void => {
				if (current.pointerId !== pointerId) return;
				const dx = current.clientX - startX;
				const dy = current.clientY - startY;
				if (!dragging && Math.hypot(dx, dy) < 4) return;
				dragging = true;
				element.classList.add('vo-panel-dragging');
				rect = {
					...start,
					x: Math.max(0, Math.min(start.x + dx, innerWidth - start.width)),
					y: Math.max(0, Math.min(start.y + dy, innerHeight - start.height)),
				};
				element.style.left = rect.x + 'px';
				element.style.top = rect.y + 'px';
				element.dataset.dropSnap = String(snapFor(rect));
			};
			const finish = (current: PointerEvent, commit: boolean): void => {
				if (current.pointerId !== pointerId) return;
				handle.removeEventListener('pointermove', onMove);
				handle.removeEventListener('pointerup', up);
				handle.removeEventListener('pointercancel', cancel);
				element.classList.remove('vo-panel-dragging');
				delete element.dataset.dropSnap;
				if (dragging && commit && !readPanelWindow(id).locked)
					xfconf.setProperty(
						channel,
						panelPath(id, 'position'),
						formatPanelPosition(snapFor(rect), rect.x + rect.width / 2, rect.y + rect.height / 2)
					);
				else layout();
			};
			const up = (current: PointerEvent): void => finish(current, true);
			const cancel = (current: PointerEvent): void => finish(current, false);
			handle.addEventListener('pointermove', onMove);
			handle.addEventListener('pointerup', up);
			handle.addEventListener('pointercancel', cancel);
		});
		return handle;
	}
	const allPluginIds = (): number[] => panelIds().flatMap((id) => [...readPanelWindow(id).pluginIds]);
	const ownerOf = (plugin: number): number | null =>
		panelIds().find((id) => readPanelWindow(id).pluginIds.includes(plugin)) ?? null;
	const item = (plugin: number): PanelPluginItem | null => {
		const type = pluginType(plugin);
		const panel = ownerOf(plugin);
		if (!type || panel === null) return null;
		return { id: plugin, type, panel, title: panelPluginInfo[type].name, removable: true };
	};
	const canAdd = (type: PanelPluginTypeName): boolean =>
		!panelPluginInfo[type].unique || !allPluginIds().some((id) => pluginType(id) === type);
	// panel_module_factory_get_unique_id(): the Applications Menu keeps id 1
	// because its properties are the fixed /plugins/plugin-1 keys.
	const uniqueId = (type: PanelPluginTypeName): number => {
		const used = new Set(allPluginIds());
		if (type === 'applicationsmenu' && !used.has(1)) return 1;
		let id = 2;
		while (used.has(id)) id++;
		return id;
	};
	const addPlugin = (panel: number, type: PanelPluginTypeName, index?: number): number | null => {
		if (!panelIds().includes(panel) || !canAdd(type)) return null;
		const id = uniqueId(type);
		const ids = [...readPanelWindow(panel).pluginIds];
		ids.splice(index === undefined ? ids.length : Math.max(0, Math.min(index, ids.length)), 0, id);
		xfconf.updatePanelTree({ [`/plugins/plugin-${id}`]: type, [`/panels/panel-${panel}/plugin-ids`]: ids }, [
			`/plugins/plugin-${id}`,
		]);
		return id;
	};
	const removePlugin = (plugin: number): void => {
		const panel = ownerOf(plugin);
		if (panel === null) return;
		xfconf.updatePanelTree(
			{ [`/panels/panel-${panel}/plugin-ids`]: readPanelWindow(panel).pluginIds.filter((id) => id !== plugin) },
			[`/plugins/plugin-${plugin}`]
		);
	};
	const placePlugin = (plugin: number, panel: number, index: number): void => {
		const from = ownerOf(plugin);
		if (from === null || !panelIds().includes(panel)) return;
		const values: Record<string, XfconfAtom> = {};
		const source = readPanelWindow(from).pluginIds.filter((id) => id !== plugin);
		const target = from === panel ? source : [...readPanelWindow(panel).pluginIds];
		target.splice(Math.max(0, Math.min(index, target.length)), 0, plugin);
		values[`/panels/panel-${panel}/plugin-ids`] = target;
		if (from !== panel) values[`/panels/panel-${from}/plugin-ids`] = source;
		xfconf.updatePanelTree(values);
	};
	const movePlugin = (plugin: number, offset: number): void => {
		const panel = ownerOf(plugin);
		if (panel === null) return;
		const index = readPanelWindow(panel).pluginIds.indexOf(plugin);
		const next = index + offset;
		if (next < 0 || next >= readPanelWindow(panel).pluginIds.length) return;
		placePlugin(plugin, panel, next);
	};
	// panel_application_new_window(): a new id, a reset property tree and a
	// staggered floating position so new panels do not overlap.
	const addPanel = (): number => {
		const ids = panelIds();
		let id = 1;
		while (ids.includes(id)) id++;
		const offset = 30 + ids.length * (panelWindowDefaults.size + 10);
		xfconf.updatePanelTree(
			{
				'/panels': [...ids, id],
				[`/panels/panel-${id}/position`]: formatPanelPosition(snap.none, 100, offset),
				[`/panels/panel-${id}/size`]: panelWindowDefaults.size,
			},
			[`/panels/panel-${id}`]
		);
		return id;
	};
	// panel_application_remove_window(): drop the panel, its plugins and all
	// of their configuration. The last panel cannot be removed.
	const removePanel = (id: number): void => {
		const ids = panelIds();
		if (!ids.includes(id) || ids.length < 2) return;
		const plugins = readPanelWindow(id).pluginIds;
		xfconf.updatePanelTree({ '/panels': ids.filter((panel) => panel !== id) }, [
			`/panels/panel-${id}`,
			...plugins.map((plugin) => `/plugins/plugin-${plugin}`),
		]);
	};
	// xfce_panel_plugin_menu_move(): pick the plugin up and drop it at the
	// pointer position on any panel. Escape or a click elsewhere cancels.
	let moving: { plugin: number; marker: HTMLElement; cleanup(): void } | null = null;
	const dropTarget = (x: number, y: number): { panel: number; index: number; marker: DOMRect } | null => {
		for (const [id, element] of panels) {
			if (element.hidden) continue;
			const box = element.getBoundingClientRect();
			if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
			const horizontal = readPanelWindow(id).horizontal;
			const children = [...element.querySelectorAll<HTMLElement>(':scope > .vo-panel-plugin')];
			let index = children.length;
			for (let position = 0; position < children.length; position++) {
				const child = children[position].getBoundingClientRect();
				if (horizontal ? x < child.left + child.width / 2 : y < child.top + child.height / 2) {
					index = position;
					break;
				}
			}
			const reference =
				children[index]?.getBoundingClientRect() ?? children.at(-1)?.getBoundingClientRect() ?? box;
			const after = index >= children.length && children.length > 0;
			const marker = horizontal
				? new DOMRect(after ? reference.right : reference.left, box.top, 2, box.height)
				: new DOMRect(box.left, after ? reference.bottom : reference.top, box.width, 2);
			return { panel: id, index, marker };
		}
		return null;
	};
	const beginMove = (plugin: number): void => {
		moving?.cleanup();
		const source = instances.get(plugin)?.instance.element;
		if (!source) return;
		const marker = document.createElement('div');
		marker.className = 'vo-panel-drop-marker';
		marker.hidden = true;
		options.root.append(marker);
		source.classList.add('vo-panel-plugin-moving');
		options.root.classList.add('vo-panel-moving');
		const onMove = (event: PointerEvent): void => {
			const target = dropTarget(event.clientX, event.clientY);
			marker.hidden = !target;
			if (!target) return;
			Object.assign(marker.style, {
				left: target.marker.x + 'px',
				top: target.marker.y + 'px',
				width: target.marker.width + 'px',
				height: target.marker.height + 'px',
			});
		};
		const onDown = (event: PointerEvent): void => {
			event.preventDefault();
			event.stopPropagation();
			const target = dropTarget(event.clientX, event.clientY);
			const original = item(plugin);
			cleanup();
			if (!target || !original) return;
			// Indexes after the plugin's own slot shift by one once it is removed.
			const ids = readPanelWindow(target.panel).pluginIds;
			const visible = ids.filter((id) => instances.has(id));
			const anchor = visible[target.index];
			let index = anchor === undefined ? ids.length : ids.indexOf(anchor);
			if (original.panel === target.panel && ids.indexOf(plugin) < index) index--;
			placePlugin(plugin, target.panel, index);
		};
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== 'Escape') return;
			event.preventDefault();
			cleanup();
		};
		const swallow = (event: MouseEvent): void => {
			event.preventDefault();
			event.stopPropagation();
		};
		const cleanup = (): void => {
			document.removeEventListener('pointermove', onMove, true);
			document.removeEventListener('pointerdown', onDown, true);
			document.removeEventListener('keydown', onKey, true);
			setTimeout(() => document.removeEventListener('click', swallow, true), 0);
			marker.remove();
			source.classList.remove('vo-panel-plugin-moving');
			options.root.classList.remove('vo-panel-moving');
			moving = null;
		};
		document.addEventListener('pointermove', onMove, true);
		document.addEventListener('pointerdown', onDown, true);
		document.addEventListener('keydown', onKey, true);
		document.addEventListener('click', swallow, true);
		moving = { plugin, marker, cleanup };
	};
	let queued = false;
	const schedule = (): void => {
		if (queued) return;
		queued = true;
		requestAnimationFrame(() => {
			queued = false;
			render();
		});
	};
	xfconf.subscribe(
		(change) => {
			if (change.path === '/panels' || change.path.startsWith('/panels/')) {
				schedule();
				return;
			}
			const plugin = /^\/plugins\/plugin-(\d+)(\/|$)/.exec(change.path);
			if (!plugin) return;
			// A property change of a plugin whose type was just removed or replaced
			// waits for the re-render instead of reading a deleted tree.
			const id = Number(plugin[1]);
			const entry = instances.get(id);
			if (!plugin[2] || !entry || pluginType(id) !== entry.type) schedule();
			else entry.instance.update();
		},
		{ channel }
	);
	// Plugins that change size (Docklike, Window Buttons) can change the
	// natural length of a length-adjusting panel.
	let relayoutQueued = false;
	const contentObserver = new MutationObserver(() => {
		if (relayoutQueued) return;
		relayoutQueued = true;
		requestAnimationFrame(() => {
			relayoutQueued = false;
			layout();
		});
	});
	const observePanels = (): void => {
		for (const element of panels.values()) contentObserver.observe(element, { childList: true, subtree: true });
	};
	window.addEventListener('resize', () => {
		layout();
		for (const entry of instances.values()) if (entry.type === 'pager') entry.instance.update();
	});
	render();
	observePanels();
	const manager: PanelManager = {
		panels: panelIds,
		panelElement: (id) => (panelIds().includes(id) ? (panels.get(id) ?? null) : null),
		panelRect: (id) => rects.get(id) ?? null,
		addPanel() {
			const id = addPanel();
			render();
			observePanels();
			return id;
		},
		removePanel(id) {
			removePanel(id);
			render();
		},
		items: (panel) =>
			panelIds().includes(panel)
				? readPanelWindow(panel)
						.pluginIds.map((id) => item(id))
						.filter((entry): entry is PanelPluginItem => !!entry && instances.has(entry.id))
				: [],
		item,
		pluginElement: (plugin) => instances.get(plugin)?.instance.element ?? null,
		canAdd,
		addPlugin(panel, type, index) {
			const id = addPlugin(panel, type, index);
			render();
			return id;
		},
		removePlugin(plugin) {
			removePlugin(plugin);
			render();
		},
		movePlugin(plugin, offset) {
			movePlugin(plugin, offset);
			render();
		},
		placePlugin(plugin, panel, index) {
			placePlugin(plugin, panel, index);
			render();
		},
		beginMove,
		updateOcclusion,
		layout,
		list: () =>
			manager.items(panelIds()[0] ?? 0).map((entry) => ({
				id: 'plugin-' + entry.id,
				type: entry.type,
				title: entry.title,
				removable: entry.removable,
			})),
	};
	current = manager;
	return manager;
};

// Compatibility for DesktopAPI.panel.plugins, which predates multiple panels.
export const legacyPluginId = (id: string): number => Number(id.replace(/^plugin-/, '')) || 0;
export const panelWindowFor = (element: Element): number | null => {
	const panel = element.closest<HTMLElement>('.vo-panel');
	return panel?.dataset.panelId ? Number(panel.dataset.panelId) : null;
};
export const pluginFor = (element: Element): number | null => {
	const plugin = element.closest<HTMLElement>('.vo-panel [data-plugin-id]');
	return plugin?.dataset.pluginId ? legacyPluginId(plugin.dataset.pluginId) : null;
};
export const panelConfig = readPanelWindow;
