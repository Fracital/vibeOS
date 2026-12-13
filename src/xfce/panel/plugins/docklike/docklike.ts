// xfce4-docklike-plugin 0.5.1, src/Plugin.cpp and register.c.
// GPL-3.0-or-later.
//
// The wasm panel runs Docklike as an external plugin: wrapper-2.0.wasm links
// it (build-xfce-panel-wasm.sh, step 3b) and talks to the panel over the
// external plugin protocol. The JS panel runs it in-process: the panel worker
// owns this object, the panel view owns DocklikeView, and their messages
// replace the wrapper's provider signals (size-changed,
// orientation-changed, screen-position-changed, configure-plugin, about,
// remote-event).
import type { PlatformServices } from '../../../../vgtk/platform/index.ts';
import type { MonitorInfo } from '../../../../vgtk/display.ts';
import { Settings } from './settings.ts';
import { AppInfos } from './app-infos.ts';
import { Xfw, type XfwWindow } from './xfw.ts';
import { Dock } from './dock.ts';
import { GroupWindow } from './group-window.ts';
import { GDK_BUTTON_MIDDLE, GDK_BUTTON_PRIMARY, type ContextMenuEntry, type Group, type ScrollDirection } from './group.ts';
import { loadThemeFile } from './theme.ts';
import type { MenuItemLabelStyle } from './group-menu-item.ts';
import { rgbaParse, type GdkRGBA } from './rgba.ts';
import type { WindowInfo } from '../../../../vgtk/platform/index.ts';
import {
	XFW_ACTION_MENU_ICON_SIZE, closeIconNames, maximizeIconNames, minimizeIconNames, xfwBroadwayWindow, xfwDummyWorkspaces,
	xfwWindowActionMenuActivate, xfwWindowActionMenuData, xfwWindowActionParse,
	type XfwActionMenuIcons, type XfwActionMenuWindow, type XfwWindowActionMenuData,
} from '../../xfw/xfw-window-action-menu.ts';

export const HELP_WEBSITE = 'https://docs.xfce.org/panel-plugins/xfce4-docklike-plugin/start';

// what the Group, GroupWindow and Dock code reaches through the Plugin,
// Settings, AppInfos, Xfw and Dock namespaces
export interface DocklikeContext {
	settings: Settings;
	appInfos: AppInfos;
	xfw: Xfw;
	dock: Dock;
	// gdk_display_get_n_monitors
	monitorCount(): number;
	// gdk_display_get_monitor_at_window of the plugin's window
	pluginMonitor(): string | null;
	isRegularFile(path: string): Promise<boolean>;
	changed(): void;
}

export interface DockMenuItemState {
	windowId: string;
	label: string;
	labelStyle: MenuItemLabelStyle;
	iconUrl: string;
	activeMenuItem: boolean;
	// what xfw_window_action_menu_new (window) reads
	actions: XfwWindowActionMenuData;
}

export interface DockGroupState {
	key: number;
	visible: boolean;
	pinned: boolean;
	active: boolean;
	windowsCount: number;
	tooltip: string | null;
	countMarkup: string;
	iconUrl: string;
	openGroup: boolean;
	hasContextMenu: boolean;
	contextMenu: ContextMenuEntry[];
	classId: string;
	// the GroupMenu box in draw order
	items: DockMenuItemState[];
}

export interface DockSettingsState {
	noWindowsListIfSingle: boolean;
	onlyDisplayVisible: boolean;
	onlyDisplayScreen: boolean;
	showPreviews: boolean;
	showWindowCount: boolean;
	middleButtonBehavior: number;
	indicatorOrientation: number;
	indicatorStyle: number;
	inactiveIndicatorStyle: number;
	indicatorColorFromTheme: boolean;
	indicatorColor: GdkRGBA;
	inactiveColor: GdkRGBA;
	forceIconSize: boolean;
	iconSize: number;
	keyComboActive: boolean;
	keyAloneActive: boolean;
}

export interface DockState {
	groups: DockGroupState[];
	spacing: number;
	iconSize: number;
	orientation: 'horizontal' | 'vertical';
	sizeRequest: [number, number];
	mode: number;
	screenPosition: number;
	settings: DockSettingsState;
	// Theme::load's file part, null for DEFAULT_THEME
	themeFile: string | null;
	launcherFolder: string;
	launcherShortcuts?: string[];
	// the XfwWindowActionMenu images
	actionIcons: XfwActionMenuIcons;
}

export type DocklikeServices = Pick<PlatformServices, 'fs' | 'garcon' | 'launcher' | 'windows' | 'icons' | 'env' | 'display'>;

// the dialog controls of SettingsDialog::popup and the State they set
const settingNames = ['noWindowsListIfSingle', 'onlyDisplayVisible', 'onlyDisplayScreen', 'showPreviews', 'showWindowCount',
	'middleButtonBehavior', 'indicatorOrientation', 'indicatorStyle', 'inactiveIndicatorStyle', 'indicatorColorFromTheme',
	'indicatorColor', 'inactiveColor', 'iconSize', 'forceIconSize', 'keyComboActive', 'keyAloneActive'] as const;
export type DockSettingName = typeof settingNames[number];

export class DocklikePlugin implements DocklikeContext {
	readonly settings: Settings;
	readonly appInfos: AppInfos;
	readonly xfw: Xfw;
	readonly dock: Dock;
	private mode = 0;
	private screenPosition = 0;
	private outputName: string | null = null;
	private themeFile: string | null = null;
	private launcherFolder = '/';
	private launcherShortcuts: string[] = [];
	private readonly icons = new Map<string, { url: string; symbolic: boolean }>();
	private readonly pendingIcons = new Set<string>();
	private queued = false;
	private initialized = false;
	private disposed = false;
	private lastSnapshotJson = '';
	private displaySubscription: (() => void) | null = null;

	constructor(private readonly services: DocklikeServices, readonly uniqueId: number, private readonly scale: number,
		private readonly emit: (state: DockState) => void, private readonly warn: (message: string) => void = () => {}) {
		this.settings = new Settings({ fs: services.fs, env: services.env, pluginName: 'docklike', uniqueId }, {
			showPreviewsChanged: () => this.changed(),
			drawGroups: () => this.dock.drawGroups(),
			onPanelResize: () => this.dock.onPanelResize(),
			themeLoad: () => void this.themeLoad(),
		});
		this.appInfos = new AppInfos({ ...services, warn });
		this.xfw = new Xfw({ windows: services.windows, monitors: () => services.display.monitors() });
		this.dock = new Dock(this);
		this.xfw.createGroupWindow = (window: XfwWindow) => new GroupWindow(this, window);
		this.xfw.changed = () => this.changed();
	}

	private backgroundInit?: () => void;

	// Plugin::init; the X11 Hotkeys::init is not compiled in the wasm build
	async init(deferBackground = false): Promise<void> {
		await Promise.all([this.settings.init(), this.themeLoad()]);
		if (this.disposed) return;
		const hasPinned = this.settings.pinnedAppList.get().length > 0;
		const loadAppInfos = async () => {
			await this.appInfos.init(this.settings.userSetApps.get(), () => {
				this.xfw.desktopEntries = this.appInfos.entries;
				this.dock.drawGroups();
			});
			if (this.disposed) return;
			this.xfw.desktopEntries = this.appInfos.entries;
			const folders = await this.appInfos.launcherFolders();
			this.launcherFolder = folders.current;
			this.launcherShortcuts = folders.shortcuts;
		};
		if (hasPinned) {
			await loadAppInfos();
			if (this.disposed) return;
		}
		this.xfw.init();
		this.dock.init();
		this.displaySubscription = this.services.display.subscribe(() => this.xfw.monitorsChanged());
		this.initialized = true;
		this.changed();
		if (!hasPinned) {
			const start = () => {
				if (this.disposed) return;
				void loadAppInfos().then(() => {
					if (this.disposed) return;
					this.dock.drawGroups();
					this.changed();
				}).catch(error => this.warn(String(error)));
			};
			if (deferBackground) this.backgroundInit = start;
			else start();
		}
	}

	startBackgroundInit(): void {
		const start = this.backgroundInit;
		this.backgroundInit = undefined;
		start?.();
	}

	// "free-data"
	dispose(): void {
		this.disposed = true;
		this.displaySubscription?.();
		this.xfw.finalize();
		for (const [, group] of this.dock.mGroups.clear()) group.destroy();
		this.appInfos.finalize();
		this.settings.finalize();
	}

	flush(): Promise<void> { return this.settings.flush(); }

	// Theme::init connects the box's style "changed"; the view reloads the
	// colors itself, the worker rereads the file here
	private async themeLoad(): Promise<void> {
		this.themeFile = await loadThemeFile(this.services.fs, this.services.env);
		this.changed();
	}

	// "size-changed", "orientation-changed" and "screen-position-changed"
	setPanel(size: number, mode: number, screenPosition: number, outputName: string | null): void {
		const orientation = mode === 0 ? 'horizontal' : 'vertical';
		this.mode = mode;
		this.screenPosition = screenPosition;
		const moved = outputName !== this.outputName;
		this.outputName = outputName;
		if (orientation !== this.dock.orientation) this.dock.onPanelOrientationChange(orientation);
		if (size !== this.dock.mPanelSize) this.dock.onPanelResize(size);
		if (moved && this.initialized) this.xfw.setVisibleGroups();
		this.changed();
	}

	monitorCount(): number { return this.services.display.monitors().length; }

	// the panel window's monitor, chosen as panel.view.ts chooseMonitor does
	pluginMonitor(): string | null {
		const monitors: MonitorInfo[] = this.services.display.monitors();
		return (monitors.find(m => m.id === this.outputName) ?? monitors.find(m => m.primary) ?? monitors[0])?.id ?? null;
	}

	async isRegularFile(path: string): Promise<boolean> {
		if (!path) return false;
		try { return !(await this.services.fs.stat(path)).directory; } catch { return false; }
	}

	changed(): void {
		if (this.queued || !this.initialized || this.disposed) return;
		this.queued = true;
		queueMicrotask(() => {
			this.queued = false;
			if (this.disposed) return;
			const snap = this.snapshot();
			const json = JSON.stringify(snap);
			if (json === this.lastSnapshotJson) return;
			this.lastSnapshotJson = json;
			this.emit(snap);
		});
	}

	private iconInfo(name: string, size: number): { url: string; symbolic: boolean } {
		if (size <= 0) return { url: '', symbolic: false };
		const key = name + '@' + size;
		const cached = this.icons.get(key);
		if (cached !== undefined) return cached;
		if (!this.pendingIcons.has(key)) {
			this.pendingIcons.add(key);
			this.services.icons.lookup(name, size, this.scale).then(
				result => this.icons.set(key, { url: result?.url ?? '', symbolic: Boolean(result?.symbolic) }),
				() => this.icons.set(key, { url: '', symbolic: false }),
			)
				.finally(() => {
					this.pendingIcons.delete(key);
					this.changed();
				});
		}
		return { url: '', symbolic: false };
	}

	private iconUrl(name: string, size: number): string {
		return this.iconInfo(name, size).url;
	}

	// the libxfce4windowing Broadway window xfw_window_action_menu_new acts on
	private actionWindow(info: WindowInfo): XfwActionMenuWindow {
		return xfwBroadwayWindow(this.services.windows, info);
	}

	// update_menu_item_image: the first icon of each list the theme has
	private actionIcons(): XfwActionMenuIcons {
		const first = (names: readonly string[]) => names.map(name => this.iconInfo(name, XFW_ACTION_MENU_ICON_SIZE)).find(info => info.url) ?? { url: '', symbolic: false };
		const min = first(minimizeIconNames);
		const max = first(maximizeIconNames);
		const close = first(closeIconNames);
		return {
			minimize: min.url,
			maximize: max.url,
			close: close.url,
			symbolic: { minimize: min.symbolic, maximize: max.symbolic, close: close.symbolic },
		};
	}

	private groupIconUrl(group: Group): string {
		if (group.mAppInfo.mIcon !== '') {
			const resolved = this.iconUrl(group.mAppInfo.mIcon, this.dock.mIconSize);
			if (resolved) return resolved;
		}
		for (const gw of group.mWindows.mList) {
			const info = gw.mXfwWindow.info;
			if (info.icon) return info.icon;
			const winIconName = this.xfw.windowIconName(gw.mXfwWindow);
			if (winIconName) {
				const resolved = this.iconUrl(winIconName, this.dock.mIconSize);
				if (resolved) return resolved;
			}
		}
		const idLower = group.mAppInfo.mName.toLowerCase();
		if (idLower === 'thunar' || idLower === 'org.xfce.thunar') {
			return this.iconUrl('org.xfce.thunar', this.dock.mIconSize)
				|| this.iconUrl('system-file-manager', this.dock.mIconSize)
				|| this.iconUrl(group.iconSource, this.dock.mIconSize);
		}
		return this.iconUrl(group.iconSource, this.dock.mIconSize);
	}

	snapshot(): DockState {
		const s = this.settings;
		const groups = this.dock.mBox.map((group): DockGroupState => ({
			key: group.key,
			visible: group.visible,
			pinned: group.mPinned,
			active: group.mActive,
			windowsCount: group.mWindowsCount.get(),
			tooltip: group.tooltip,
			countMarkup: group.countMarkup,
			iconUrl: this.groupIconUrl(group),
			openGroup: group.openGroup,
			hasContextMenu: group.hasContextMenu(),
			contextMenu: group.buildContextMenu(),
			classId: group.mAppInfo.mName,
			items: group.mGroupMenu.drawOrder().map(item => {
				const info = item.mGroupWindow.mXfwWindow.info;
				return {
					windowId: info.id,
					label: item.labelText,
					labelStyle: item.labelStyle,
					iconUrl: item.iconUrl ?? (item.iconName ? this.iconUrl(item.iconName, 16) : ''),
					activeMenuItem: item.activeMenuItem,
					actions: xfwWindowActionMenuData(this.actionWindow(info), xfwDummyWorkspaces(this.services.windows)),
				};
			}),
		}));
		return {
			groups,
			spacing: this.dock.spacing,
			iconSize: this.dock.mIconSize,
			orientation: this.dock.orientation,
			sizeRequest: this.dock.sizeRequest,
			mode: this.mode,
			screenPosition: this.screenPosition,
			settings: {
				noWindowsListIfSingle: s.noWindowsListIfSingle.get(),
				onlyDisplayVisible: s.onlyDisplayVisible.get(),
				onlyDisplayScreen: s.onlyDisplayScreen.get(),
				showPreviews: s.showPreviews.get(),
				showWindowCount: s.showWindowCount.get(),
				middleButtonBehavior: s.middleButtonBehavior.get(),
				indicatorOrientation: s.indicatorOrientation.get(),
				indicatorStyle: s.indicatorStyle.get(),
				inactiveIndicatorStyle: s.inactiveIndicatorStyle.get(),
				indicatorColorFromTheme: s.indicatorColorFromTheme.get(),
				indicatorColor: { ...s.indicatorColor.get() },
				inactiveColor: { ...s.inactiveColor.get() },
				forceIconSize: s.forceIconSize.get(),
				iconSize: s.iconSize.get(),
				keyComboActive: s.keyComboActive.get(),
				keyAloneActive: s.keyAloneActive.get(),
			},
			themeFile: this.themeFile,
			launcherFolder: this.launcherFolder,
			launcherShortcuts: [...this.launcherShortcuts],
			actionIcons: this.actionIcons(),
		};
	}

	private group(key: unknown): Group | undefined {
		return this.dock.mBox.find(group => group.key === key);
	}

	private groupWindow(id: unknown): GroupWindow | undefined {
		return this.xfw.mGroupWindows.mList.find(pair => pair[0].id === id)?.[1];
	}

	// a SettingsDialog control changed: the State it sets, plus the
	// Xfw::setVisibleGroups the two visibility toggles call
	setSetting(name: DockSettingName, value: unknown): void {
		const s = this.settings;
		switch (name) {
			case 'indicatorColor':
			case 'inactiveColor': {
				const color = typeof value === 'string' ? rgbaParse(value) : null;
				if (color) s[name].set(color);
				return;
			}
			case 'middleButtonBehavior':
			case 'indicatorOrientation':
			case 'indicatorStyle':
			case 'inactiveIndicatorStyle':
			case 'iconSize':
				if (typeof value === 'number' && Number.isInteger(value)) s[name].set(value);
				return;
			default:
				if (typeof value !== 'boolean') return;
				s[name].set(value);
				if (name === 'onlyDisplayVisible' || name === 'onlyDisplayScreen') this.xfw.setVisibleGroups();
		}
	}

	// view input; "now" is the event time the C passes as a timestamp
	async event(name: string, args: unknown[]): Promise<void> {
		const now = Date.now() & 0xffffffff;
		switch (name) {
			case 'release': {
				const [key, button, shift] = args;
				if (button !== GDK_BUTTON_PRIMARY && button !== GDK_BUTTON_MIDDLE) return;
				this.group(key)?.onButtonRelease(button, shift === true, now);
				return;
			}
			case 'scroll': {
				const [key, direction] = args;
				if (direction === 'up' || direction === 'down' || direction === 'smooth') this.group(key)?.scrollWindows(now, direction as ScrollDirection);
				return;
			}
			case 'foreign-drag': this.group(args[0])?.onForeignDragMotion(now); return;
			case 'move': {
				const moving = this.group(args[0]), dest = this.group(args[1]);
				if (moving && dest) await dest.onDragDataReceived(moving);
				return;
			}
			case 'pin-toggle': await this.group(args[0])?.pinToggled(); return;
			case 'edit': this.group(args[0])?.mAppInfo.edit(); return;
			case 'launch-action': if (typeof args[1] === 'string') this.group(args[0])?.mAppInfo.launchAction(args[1]); return;
			case 'close-all': this.group(args[0])?.closeAll(); return;
			case 'remove': await this.group(args[0])?.removePinned(); return;
			case 'select-launcher': {
				const group = this.group(args[0]);
				if (group && typeof args[1] === 'string' && await this.appInfos.selectLauncher(group.mAppInfo.mName, args[1], this.settings.userSetApps))
					this.dock.drawGroups();
				return;
			}
			case 'create-launcher': {
				const group = this.group(args[0]);
				if (group) this.appInfos.createLauncher(group.mAppInfo.mName);
				return;
			}
			case 'activate-window': this.groupWindow(args[0])?.activate(now); return;
			case 'close-window': {
				const groupWindow = this.groupWindow(args[0]);
				if (groupWindow) this.xfw.close(groupWindow, 0);
				return;
			}
			// an item of the window's XfwWindowActionMenu (xfw/xfw-window-action-menu.ts)
			case 'window-action': {
				const groupWindow = this.groupWindow(args[0]);
				const action = xfwWindowActionParse(args[1]);
				if (!groupWindow || !action) return;
				xfwWindowActionMenuActivate(this.actionWindow(groupWindow.mXfwWindow.info), xfwDummyWorkspaces(this.services.windows), action);
				return;
			}
			case 'setting':
				if ((settingNames as readonly unknown[]).includes(args[0])) this.setSetting(args[0] as DockSettingName, args[1]);
				return;
			case 'help': await this.services.launcher.openUri(HELP_WEBSITE); return;
		}
	}
}
