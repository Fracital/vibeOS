// xfce4-panel e801d6e2, plugins/tasklist/tasklist.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>. GPL-2.0-or-later.
// TasklistPlugin on the worker side: property binding and the
// include-all-monitors migration of tasklist_plugin_construct, the size, mode
// and nrows forwarding, and the platform half of XfceTasklist (icons,
// /proc/<pid>/exe, spawning, timers). The handle and the dialog are views.
import type { PlatformServices, XfconfChannel } from '../../../../vgtk/platform/index.ts';
import type { MonitorInfo } from '../../../../vgtk/display.ts';
import type { PanelProperties } from '../../panel-application.ts';
import { XfwScreen, desktopAppInfoGet, type XfwDesktopInfo } from './tasklist-xfw.ts';
import { TasklistWidget, MONITORS_TO_INCLUDE_ALL, MONITORS_TO_INCLUDE_PANEL, type TasklistHost, type TasklistIcon, type TasklistState } from './tasklist-widget.ts';

// the icon name lists of xfw-window-action-menu.c; the first one the theme
// has wins
const minimizeIconNames = ['window-minimize-symbolic', 'window-minimize', 'xfce-wm-minimize'];
const maximizeIconNames = ['window-maximize-symbolic', 'window-maximize', 'xfce-wm-maximize'];
const closeIconNames = ['window-close-symbolic', 'window-close'];
// GTK_ICON_SIZE_MENU
const MENU_ICON_SIZE = 16;

export interface TasklistMenuIcons { minimize: string; maximize: string; close: string }
export interface TasklistPluginState extends TasklistState { menuIcons: TasklistMenuIcons }

export interface TasklistPluginOptions {
	services: PlatformServices;
	channel: XfconfChannel;
	propertyBase: string;
	properties: PanelProperties;
	panelProperties: PanelProperties;
	size: number;
	nrows: number;
	mode: number;
	iconSize: number;
	scale: number;
	changed: (state: TasklistPluginState) => void;
	error: (primary: string, secondary: string) => void;
}

// the panel window's monitor, as panel.view.ts places the panel
function panelMonitorIndex(monitors: readonly MonitorInfo[], panel: PanelProperties): number {
	const output = panel['output-name'];
	let index = monitors.findIndex(monitor => monitor.id === output);
	if (index < 0) index = monitors.findIndex(monitor => monitor.primary);
	return index < 0 && monitors.length ? 0 : index;
}

export class TasklistPlugin {
	readonly screen: XfwScreen;
	readonly tasklist: TasklistWidget;
	private desktop = new Map<string, XfwDesktopInfo | undefined>();
	private entries: Parameters<typeof desktopAppInfoGet>[0] = [];
	private readonly icons = new Map<string, string>();
	private readonly pendingIcons = new Set<string>();
	private readonly instancePaths = new Map<number, string | null>();
	private readonly pendingPaths = new Set<number>();
	private menuIcons: TasklistMenuIcons = { minimize: '', maximize: '', close: '' };
	private scheduled = false;
	private disposed = false;
	private unsubscribeDisplay?: () => void;
	private iconSize: number;
	private panelProperties: PanelProperties;

	// tasklist_plugin_init: the handle and the box are in the view
	constructor(private readonly options: TasklistPluginOptions) {
		this.iconSize = options.iconSize;
		this.panelProperties = options.panelProperties;
		const services = options.services;
		this.screen = new XfwScreen({
			windows: services.windows,
			windowState: services.windowState,
			desktop: appId => {
				if (!this.desktop.has(appId)) this.desktop.set(appId, desktopAppInfoGet(this.entries, appId));
				return this.desktop.get(appId);
			},
			monitors: () => services.display.monitors(),
			error: error => console.error('tasklist:', error),
		});
		const host: TasklistHost = {
			queueResize: () => this.queueChanged(),
			iconSize: () => this.iconSize,
			panelMonitor: () => panelMonitorIndex(services.display.monitors(), this.panelProperties),
			nMonitors: () => services.display.monitors().length,
			instancePath: pid => this.instancePath(pid),
			spawn: async path => { await services.launcher.spawn([path]); },
			showError: (primary, secondary) => options.error(primary, secondary),
			timers: { start: (callback, ms) => setInterval(callback, ms), stop: handle => clearInterval(handle as ReturnType<typeof setInterval>) },
			idle: callback => queueMicrotask(() => { if (!this.disposed) callback(); }),
			now: () => Date.now() * 1000,
		};
		this.tasklist = new TasklistWidget(this.screen, host);
	}

	// tasklist_plugin_construct
	async construct(): Promise<void> {
		const { channel, propertyBase } = this.options;
		const properties = { ...this.options.properties };
		// backward compatibility
		const oldProperty = propertyBase + '/include-all-monitors';
		const newProperty = propertyBase + '/monitors-to-include';
		if (!(await channel.hasProperty(newProperty)) && await channel.hasProperty(oldProperty)) {
			const value = (await channel.getProperty(oldProperty, false)) === true ? MONITORS_TO_INCLUDE_ALL : MONITORS_TO_INCLUDE_PANEL;
			properties['monitors-to-include'] = value;
			await channel.setProperty(newProperty, value, 's');
		}
		this.tasklist.setProperties(properties);
		this.tasklistPluginModeChanged(this.options.mode);
		this.tasklistPluginNrowsChanged(this.options.nrows);
		this.tasklistPluginSizeChanged(this.options.size);
		await this.loadDesktopEntries();
		await this.loadMenuIcons();
		// the widget is realized when the panel shows it
		this.screen.start();
		this.tasklist.realize();
		this.unsubscribeDisplay = this.options.services.display.subscribe(() => {
			this.screen.monitorsChanged();
			this.tasklistPluginScreenPositionChanged();
		});
		this.tasklistPluginScreenPositionChanged();
	}

	// a reload of the panel configuration: the bindings and provider
	// properties apply to the live tasklist, as on a running panel
	async update(properties: PanelProperties, panelProperties: PanelProperties, size: number, nrows: number, mode: number, iconSize: number): Promise<void> {
		this.panelProperties = panelProperties;
		this.tasklist.setProperties(properties);
		this.tasklistPluginModeChanged(mode);
		this.tasklistPluginNrowsChanged(nrows);
		// a reload also follows icon theme changes: look every icon up again
		this.iconSize = iconSize;
		this.icons.clear();
		this.tasklistPluginSizeChanged(size);
		await this.loadDesktopEntries();
		await this.loadMenuIcons();
		this.tasklistPluginScreenPositionChanged();
	}

	private async loadDesktopEntries(): Promise<void> {
		try {
			this.entries = await this.options.services.garcon.listApplications();
		} catch {
			this.entries = [];
		}
		this.desktop.clear();
		this.screen.refreshDesktopInfo();
	}

	private async lookupFirst(names: string[], size: number): Promise<string> {
		for (const name of names) {
			const result = await this.options.services.icons.lookup(name, size, this.options.scale);
			if (result) return result.url;
		}
		return '';
	}
	private async loadMenuIcons(): Promise<void> {
		this.menuIcons = {
			minimize: await this.lookupFirst(minimizeIconNames, MENU_ICON_SIZE),
			maximize: await this.lookupFirst(maximizeIconNames, MENU_ICON_SIZE),
			close: await this.lookupFirst(closeIconNames, MENU_ICON_SIZE),
		};
	}

	// xfw_window_get_icon and xfw_application_get_icon load the GIcon
	// at the requested size; a failed load is an empty image
	private resolveIcon(icon: TasklistIcon | null): TasklistIcon | null {
		if (!icon || icon.url !== undefined || icon.name === undefined) return icon;
		const key = icon.name + '@' + icon.size;
		const url = this.icons.get(key);
		if (url !== undefined) return { url, size: icon.size };
		if (!this.pendingIcons.has(key)) {
			this.pendingIcons.add(key);
			void this.options.services.icons.lookup(icon.name, icon.size, this.options.scale).then(result => {
				this.icons.set(key, result?.url ?? '');
			}, () => this.icons.set(key, '')).finally(() => {
				this.pendingIcons.delete(key);
				this.queueChanged();
			});
		}
		return { url: '', size: icon.size };
	}

	// g_file_test ("/proc/<pid>/exe", EXISTS | IS_SYMLINK) on the guest
	private instancePath(pid: number): string | null | undefined {
		if (this.instancePaths.has(pid)) return this.instancePaths.get(pid);
		if (!this.pendingPaths.has(pid)) {
			this.pendingPaths.add(pid);
			const path = '/proc/' + pid + '/exe';
			const fs = this.options.services.fs;
			void (fs.lstat ? fs.lstat(path) : fs.stat(path)).then(() => this.instancePaths.set(pid, path), () => this.instancePaths.set(pid, null)).finally(() => {
				this.pendingPaths.delete(pid);
				this.queueChanged();
			});
		}
		return undefined;
	}

	private queueChanged(): void {
		if (this.scheduled || this.disposed) return;
		this.scheduled = true;
		queueMicrotask(() => {
			this.scheduled = false;
			if (!this.disposed) this.options.changed(this.snapshot());
		});
	}

	snapshot(): TasklistPluginState {
		const state = this.tasklist.snapshot();
		for (const button of state.buttons) button.icon = this.resolveIcon(button.icon);
		return { ...state, menuIcons: this.menuIcons };
	}

	// tasklist_plugin_mode_changed
	tasklistPluginModeChanged(mode: number): void { this.tasklist.setMode(mode); }
	// tasklist_plugin_size_changed
	tasklistPluginSizeChanged(size: number): boolean {
		this.tasklist.setSize(size);
		return true;
	}
	// tasklist_plugin_nrows_changed
	tasklistPluginNrowsChanged(nrows: number): void { this.tasklist.setNrows(nrows); }
	// tasklist_plugin_screen_position_changed: also when the panel moves
	// to another monitor
	tasklistPluginScreenPositionChanged(): void { this.tasklist.updateMonitorGeometry(); }

	// view events
	async event(name: string, value: string): Promise<void> {
		let args: unknown;
		try {
			args = JSON.parse(value);
		} catch {
			return;
		}
		if (!Array.isArray(args)) return;
		const child = typeof args[0] === 'string' ? this.tasklist.getChild(args[0]) : undefined;
		switch (name) {
			case 'tasklist-activate':
				if (child) await this.tasklist.buttonActivate(child);
				break;
			case 'tasklist-release':
				if (child && typeof args[1] === 'number') {
					if (child.type === 1) await this.tasklist.groupButtonButtonReleaseEvent(child, args[1]);
					else await this.tasklist.buttonButtonReleaseEvent(child, args[1], args[2] === true);
				}
				break;
			case 'tasklist-drag-activate':
				if (child) this.tasklist.childDragMotionTimeout(child);
				break;
			case 'tasklist-scroll':
				if (typeof args[0] === 'number') this.tasklist.scrollEvent(args[0], Number(args[1]) || 0, Number(args[2]) || 0);
				break;
			case 'tasklist-action':
				if (child && typeof args[1] === 'string') this.tasklist.windowAction(child, args[1], typeof args[2] === 'number' ? args[2] : undefined);
				break;
			case 'tasklist-group':
				if (child && child.type === 1) {
					if (args[1] === 'minimize-all') this.tasklist.groupButtonMenuMinimizeAll(child);
					else if (args[1] === 'unminimize-all') this.tasklist.groupButtonMenuUnminimizeAll(child);
					else if (args[1] === 'maximize-all') this.tasklist.groupButtonMenuMaximizeAll(child);
					else if (args[1] === 'unmaximize-all') this.tasklist.groupButtonMenuUnmaximizeAll(child);
					else if (args[1] === 'close-all') this.tasklist.groupButtonMenuCloseAll(child);
				}
				break;
			case 'tasklist-menu-close':
				if (child) this.tasklist.groupButtonMenuClose(child);
				break;
			case 'tasklist-launch':
				if (child) await this.tasklist.buttonStartNewInstanceClicked(child);
				break;
			case 'tasklist-drop':
				if (child && typeof args[1] === 'string') this.tasklist.buttonDragDataReceived(child, args[1], args[2] === true);
				break;
			case 'tasklist-group-allocate':
				if (child) this.tasklist.groupButtonButtonSizeAllocate(child);
				break;
		}
		await this.screen.idle();
	}

	dispose(): void {
		this.disposed = true;
		this.unsubscribeDisplay?.();
		this.tasklist.unrealize();
		this.tasklist.finalize();
		this.screen.dispose();
	}
}
