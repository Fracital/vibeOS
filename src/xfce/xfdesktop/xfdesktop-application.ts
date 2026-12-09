// xfdesktop src/xfdesktop-application.c, 37729c47 with
// wasm/xfce/patches/xfdesktop-37729c47-broadway.patch.
// Copyright (c) 2006,2024 Brian Tarricone, <brian@tarricone.org>
// Copyright (c) 2010-2011 Jannis Pohlmann, <jannis@xfce.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker side of XfdesktopApplication. GApplication's use count, action
// map, local options and command line are modeled here; the D-Bus export
// of the actions is application.ts. Menus and dialogs the application
// starts are described to the view and answered with messages.
// Out of scope (ENABLE_X11 absent): cancel_wait_for_wm, wait_for_wm_complete,
// the desktop manager selection window, --disable-wm-check, and scroll_cb's
// only body (it returns FALSE and is connected only on X11).
// Out of scope (ENABLE_WAYLAND absent): gtk-layer-shell checks.
// Out of scope (HAVE_LIBNOTIFY absent): xfdesktop_notify_uninit.
import { GObject } from '../../vgtk/object.ts';
import type { CloneValue } from '../../vgtk/shell.ts';
import type { PlatformServices, XfconfChannel } from '../../vgtk/platform/index.ts';
import {
	GtkAccelGroup, GtkAccelMap, xfceGtkAccelGroupConnectActionEntries, xfceGtkAccelGroupDisconnectActionEntries,
	type XfceGtkActionEntry,
} from './common/gtk-accel.ts';
import { getDesktopActions, XfceDesktopActions } from './common/xfdesktop-keyboard-shortcuts.ts';
import { xfconfGPropertyBind, xfconfGPropertyUnbind } from './common/xfconf-binding.ts';
import { menuPopulate, type DesktopMenu } from './menu.ts';
import { windowlistPopulate, type WindowListMenu } from './windowlist.ts';
import type { MenuIcon, MenuItem } from './messages.ts';
import { checkBoolOption, parseLocalOptions } from './options.ts';
import { XfceSessionClient, XfceSessionClientPriority, type XfceSessionClientOptionGroup } from './xfce-session-client.ts';
import { bootMark } from '../../vgtk/platform/bootTrace.ts';
import { XfdesktopBackdropManager } from './backdrop/xfdesktop-backdrop-manager.ts';
import { GdkScreen, XfceDesktop } from './xfce-desktop.ts';
import { GDK_CONTROL_MASK, GDK_SHIFT_MASK, type XfceDesktopEvent, type XfceDesktopHandle } from './xfce-desktop-handle.ts';
import { xfwScreenGetDefault, xfwScreenReleaseDefault, type XfwMonitor, type XfwScreen } from './xfw-screen.ts';
import {
	XfdesktopIconViewManagerSortFlags,
	type XfdesktopDialogRunner, type XfdesktopIconViewManager,
} from './xfdesktop-icon-view-manager.ts';
import { XfdesktopIconViewProxy } from './xfdesktop-icon-view-proxy.ts';
import { xfdesktopIconViewHolderNew } from './xfdesktop-icon-view-holder.ts';
import { ICON_VIEW_MESSAGE } from './icon-view-messages.ts';
import type { XfdesktopIconViewHandle, XfdesktopIconViewHolderHandle } from './xfdesktop-icon-view-handle.ts';
import { newFileIconManager, XfdesktopFileIconViewProxy, type FileIconManagerHandle } from './xfdesktop-file-icon-manager-wiring.ts';
import { resolveMenuIcons, type XfdesktopMenuItem } from './xfdesktop-file-icon-manager-menu.ts';
import type {
	XfceMessageDialogDescription, XfdesktopFileIconManagerDialogRunner, XfdesktopMonitorChooserDescription,
	XfdesktopMonitorChooserDialog, XfdesktopMonitorChooserResponse, XfdesktopPopupMenu,
} from './xfdesktop-file-icon-manager-types.ts';
import { resolveThemedIcon, type ContentTypeHierarchy, type EditableFileCreateDialogRequest, type FileCreatePromptHost, type XfdesktopFileUtils } from './file-utils.ts';
import {
	hasMenuArrangeIcons, isActivatableContextMenu, xfdesktopFileIconManagerNew, xfdesktopWindowIconManagerNew, type LegacyIconBackend,
} from './icon-view-manager-factory.ts';

export const ACTION_RELOAD = 'reload';
export const ACTION_NEXT = 'next';
export const ACTION_MENU = 'menu';
export const ACTION_ARRANGE = 'arrange';
export const ACTION_DEBUG = 'debug';
export const ACTION_QUIT = 'quit';

export const OPTION_VERSION = 'version';
export const OPTION_RELOAD = ACTION_RELOAD;
export const OPTION_NEXT = ACTION_NEXT;
export const OPTION_MENU = ACTION_MENU;
export const OPTION_WINDOWLIST = 'windowlist';
export const OPTION_ARRANGE = ACTION_ARRANGE;
export const OPTION_ENABLE_DEBUG = 'enable-debug';
export const OPTION_DISABLE_DEBUG = 'disable-debug';
export const OPTION_QUIT = ACTION_QUIT;

// xfdesktop-common.h
export const XFDESKTOP_CHANNEL = 'xfce4-desktop';
export const DESKTOP_ICONS_STYLE_PROP = '/desktop-icons/style';
export const enum XfceDesktopIconStyle {
	None = 0,
	Windows = 1,
	Files = 2,
}
// ENABLE_FILE_ICONS is defined, so the default is FILES.
export const ICON_STYLE_DEFAULT = XfceDesktopIconStyle.Files;

const PACKAGE = 'xfdesktop';
const GTK_RESPONSE_ACCEPT = -3;
const GTK_RESPONSE_CANCEL = -6;
const GTK_RESPONSE_NONE = -1;
const SIGHUP = 1;
const SIGINT = 2;
const SIGTERM = 15;

// g_print writes to a line-buffered stream: the console gets whole lines.
function lineWriter(write: (line: string) => void): (text: string) => void {
	let pending = '';
	return text => {
		const lines = (pending + text).split('\n');
		pending = lines.pop() ?? '';
		for (const line of lines) write(line);
	};
}

/** Exit of the process the way exit() or a GApplication status ends it. */
export class XfdesktopExit extends Error {
	constructor(readonly status: number) {
		super(PACKAGE + ' exited with status ' + status);
	}
}

/** The libxfce4session-client calls xfdesktop makes (xfce-session-client.ts). */
export interface XfceSessionClientApi extends GObject {
	setRestartStyle(style: 'immediately'): Promise<void>;
	setPriority(priority: number): Promise<void>;
	setDesktopFile(path: string): Promise<void>;
	connectToSessionManager(): Promise<{ ok: boolean; error?: string }>;
	requestShutdown(hint: 'ask'): Promise<void>;
	discard(): Promise<void>;
}

/** One menu the application has popped up, as the view shows it. */
interface ActiveRootMenu {
	serial: number;
	desktop: XfceDesktopHandle;
	items: MenuItem[];
	activate?: (action: string, time: number) => void;
	/** GtkMenuShell "deactivate" of a manager-built menu. */
	deactivate?: () => void;
}

/** do_menu_popup's view message. */
export interface DesktopMenuPopup {
	serial: number;
	desktopId: string;
	menuParent: string | null;
	items: MenuItem[];
	button: number;
	x: number;
	y: number;
	time: number;
}

/** A modal dialog the view runs and answers with desktop-dialog-response. */
export type DesktopDialogRequest =
	| {
		serial: number;
		kind: 'arrange-icons';
		/** dialog-question, resolved by the worker's icon service. */
		icon?: string;
	}
	| {
		serial: number;
		/** xfce_message_dialog: primary is markup. */
		kind: 'message';
		parent: string | null;
		title: string;
		icon?: string;
		primary: string;
		secondary: string | null;
		buttons: { icon?: string; label: string; response: number }[];
	}
	| ({
		serial: number;
		/** xfdesktop-monitor-chooser-ui.glade as begin_create_icon_view fills it. */
		kind: 'monitor-chooser';
		parent: string;
		icon?: string;
	} & Omit<XfdesktopMonitorChooserDescription, 'transientFor'>);
export interface DesktopDialogResponse {
	serial: number;
	response: number;
	doNotAskAgain?: boolean;
	/** monitor chooser: radio_select_monitor and the selected row */
	selectMonitor?: boolean;
	selectedRow?: number | null;
}

/** show_editable_file_create_dialog, run by the view (file-utils.view.ts). */
export interface DesktopPromptRequest {
	token: number;
	title: string;
	icon?: string;
	prompt: string;
	prefill: string;
	parent?: string;
	errorPrimaryText: string;
	errorIcon?: string;
}

type PopulateMenuFunc = (menu: MenuItem[] | null, scaleFactor: number) => MenuItem[] | null;

export interface XfdesktopApplicationOptions {
	services: PlatformServices;
	/** The xfce4-desktop channel the rest of the program shares. */
	channel: XfconfChannel | null;
	/** Messages to the program's view. */
	send(type: string, payload?: CloneValue): void;
	/** The process ends: the native port closes its view. */
	exit?(status: number): void | Promise<void>;
	/** g_print and g_printerr. */
	print?(text: string): void;
	printerr?(text: string): void;
	/** menu.c and windowlist.c state, and the menu items they populate with. */
	desktopMenu: DesktopMenu;
	windowListMenu: WindowListMenu;
	menuItems: {
		applications(): MenuItem[]; applicationsIcon(): MenuIcon | undefined; windows(): MenuItem[];
		/** The worker's menu cache exists (it is built after the desktop first paints). */
		ready?(): boolean;
		/** Runs CALLBACK once the menu cache exists. */
		whenReady?(callback: () => void): void;
	};
	/** g_get_user_special_dir (G_USER_DIRECTORY_DESKTOP). */
	desktopDirectory: string;
	/** The existing icon code the manager adapters drive. */
	iconBackend: LegacyIconBackend;
	/** What the file icon manager is built over (the worker's GIO and file utilities). */
	fileIcons?: { fileUtils: XfdesktopFileUtils; mime: ContentTypeHierarchy; templatesDir: string | null };
	/** xfdesktop_keyboard_shortcuts_init / _shutdown (common/, other owner). */
	keyboardShortcuts?: { init(): void; shutdown(): void };
	/** xfdesktop_migrate_backdrop_settings (common/, other owner). */
	migrateBackdropSettings?(channel: XfconfChannel): void;
	/** xfdesktop_debug_set (common/, other owner). */
	debugSet?(enabled: boolean): void;
	/** xfdesktop_backdrop_manager_new; defaults to the translated manager over this screen. */
	backdropManagerNew?(screen: XfwScreen, channel: XfconfChannel): XfdesktopBackdropManager;
	/** xfce_session_client_new; defaults to the D-Bus client over services.bus. */
	sessionClientNew?(): XfceSessionClientApi;
	/** getpid, for the session client's restart command. */
	pid?: number;
	reportError?(error: unknown): void;
	/** The GDK windowing backend; the wasm build runs on Broadway. */
	windowing?: 'broadway' | 'x11' | 'wayland';
}

export class XfdesktopApplication extends GObject implements XfdesktopFileIconManagerDialogRunner {
	private readonly options: XfdesktopApplicationOptions;
	private readonly services: PlatformServices;
	private readonly print: (text: string) => void;
	private readonly printerr: (text: string) => void;
	private readonly reportError: (error: unknown) => void;

	private channel: XfconfChannel | null = null;
	private screen: XfwScreen | null = null;
	private gdkscreen: GdkScreen | null = null;
	private backdropManager: XfdesktopBackdropManager | null = null;

	private accelGroup: GtkAccelGroup | null = null;

	private desktops: XfceDesktop[] = [];
	private readonly monitors = new Map<XfwMonitor, XfceDesktop>();
	private readonly changedMonitors = new Map<XfceDesktop, XfwMonitor>();
	private changedMonitorsIdleId: ReturnType<typeof setTimeout> | 0 = 0;

	private args: { version: boolean; hasRemoteOnlyCommand: boolean } | null;

	private sessionClient: XfceSessionClientApi | null = null;

	private iconStyle = -1;
	private iconViewManager: XfdesktopIconViewManager | null = null;
	// The file icon manager awaits its GIO reads; a style change meanwhile
	// drops the one under construction.
	private fileIconHandle: FileIconManagerHandle | null = null;
	private iconViewManagerToken = 0;
	private iconViewManagerReady: Promise<void> = Promise.resolve();
	private readonly disposals = new Set<Promise<void>>();
	// gtk_get_current_event_time: the time of the view event being handled.
	private currentEventTime = 0;
	private nextPromptToken = 0;
	private readonly prompts = new Map<number, (value: string | null) => void>();

	private activeRootMenu: ActiveRootMenu | null = null;

	// GApplication state
	private readonly actions = new Map<string, { parameterType: 'b' | null }>();
	private useCount = 0;
	private startedUp = false;
	private quitting = false;
	private finished?: Promise<void>;
	private readonly windows: XfceDesktop[] = [];

	private readonly signalHandlers = new Map<number, (sig: number) => void>();
	private accelMapHandler = 0;
	private iconStyleBinding = 0;
	private screenHandlers: number[] = [];
	private readonly monitorHandlers = new Map<XfwMonitor, number[]>();
	private readonly desktopHandlers = new Map<XfceDesktop, number[]>();
	private nextSerial = 0;
	private readonly dialogs = new Map<number, { request: DesktopDialogRequest; resolve(response: DesktopDialogResponse): void }>();

	// xfdesktop-application.c xfdesktop_application_class_init
	// xfdesktop-application.c xfdesktop_application_init
	// xfdesktop-application.c xfdesktop_application_get: one instance per
	// program, application-id org.xfce.xfdesktop, G_APPLICATION_HANDLES_COMMAND_LINE.
	constructor(options: XfdesktopApplicationOptions) {
		super({});
		this.options = options;
		this.services = options.services;
		this.print = options.print ?? lineWriter(line => console.log(line));
		this.printerr = options.printerr ?? lineWriter(line => console.error(line));
		this.reportError = options.reportError ?? (error => console.error(error));

		// xfdesktop_application_init
		this.args = { version: false, hasRemoteOnlyCommand: false };
		this.iconStyle = -1;
		// g_application_add_main_option_entries: options.ts main entries.
		const actions: [string, 'b' | null][] = [
			[ACTION_RELOAD, null],
			[ACTION_NEXT, null],
			[ACTION_QUIT, null],
			[ACTION_MENU, 'b'],
			[ACTION_ARRANGE, null],
			[ACTION_DEBUG, 'b'],
		];
		for (const [name, parameterType] of actions) this.actions.set(name, { parameterType });

		this.constructed();
	}

	// xfdesktop-application.c xfdesktop_application_constructed
	private constructed(): void {
		if (this.options.channel === null) {
			console.warn(PACKAGE + ': unable to connect to settings daemon: no xfconf channel.  Defaults will be used');
		} else {
			this.channel = this.options.channel;
		}
	}

	// xfdesktop-application.c xfdesktop_application_get_property
	override getProperty<T>(name: string): T {
		if (name === 'icon-style') return this.iconStyle as T;
		return super.getProperty<T>(name);
	}

	// xfdesktop-application.c xfdesktop_application_set_property
	override setProperty(name: string, value: unknown): void {
		switch (name) {
			case 'icon-style':
				this.setIconStyle(Number(value));
				this.notify(name);
				break;
			default:
				console.warn('XfdesktopApplication: invalid property ' + name);
				break;
		}
	}

	// xfdesktop-application.c xfdesktop_application_finalize, plus the
	// objects the process exit releases upstream (manager, backdrop manager).
	private finalize(): void {
		if (this.accelGroup !== null) {
			const actions = getDesktopActions(desktopActionFixup);
			xfceGtkAccelGroupDisconnectActionEntries(this.accelGroup, actions);
			this.accelGroup = null;
		}

		if (this.accelMapHandler) GtkAccelMap.get().disconnect(this.accelMapHandler);
		this.accelMapHandler = 0;
		this.options.keyboardShortcuts?.shutdown();

		if (this.changedMonitorsIdleId !== 0) {
			clearTimeout(this.changedMonitorsIdleId);
			this.changedMonitorsIdleId = 0;
		}
		this.changedMonitors.clear();

		this.args = null;
		this.monitors.clear();

		// ENABLE_X11: cancel_wait_for_wm and the selection window, absent.

		if (this.iconStyleBinding) xfconfGPropertyUnbind(this.iconStyleBinding);
		this.iconStyleBinding = 0;
		this.disposeIconViewManager();
		this.backdropManager?.dispose();
		this.backdropManager = null;
		for (const dialog of [...this.dialogs.values()]) dialog.resolve({ serial: dialog.request.serial, response: GTK_RESPONSE_NONE });
		this.dialogs.clear();
		for (const resolve of [...this.prompts.values()]) resolve(null);
		this.prompts.clear();
	}

	// g_object_unref of the manager; the file icon manager's position file
	// flush and caches finish asynchronously before the process exits.
	private disposeIconViewManager(): void {
		this.iconViewManagerToken++;
		const handle = this.fileIconHandle;
		this.fileIconHandle = null;
		if (handle !== null) {
			const disposal = handle.disposeAsync().catch(this.reportError);
			this.disposals.add(disposal);
			void disposal.finally(() => this.disposals.delete(disposal));
		} else {
			this.iconViewManager?.dispose();
		}
		this.iconViewManager = null;
	}

	// xfdesktop-application.c session_logout
	private sessionLogout(): void {
		if (this.sessionClient !== null) {
			void this.sessionClient.requestShutdown('ask').catch(this.reportError);
		}
	}

	// xfdesktop-application.c session_replaced
	private sessionReplaced(): boolean {
		console.info('Another instance of xfdesktop has replaced us; quitting');
		// gtk_main_quit: no nested main loop runs; the application quits.
		this.quit();
		return false;
	}

	// xfdesktop-application.c session_die
	private sessionDie(): void {
		// Release our own hold on the app
		this.release();

		// ENABLE_X11: cancel_wait_for_wm, absent.

		// gtk_main_level () is 0: no nested gtk_main loops to quit.

		this.quit();
	}

	// xfdesktop-application.c reload_idle_cb
	private reloadIdleCb(): boolean {
		for (const desktop of [...this.desktops]) {
			desktop.refresh();
		}

		if (this.iconViewManager !== null) {
			this.iconViewManager.reload();
		}

		this.release();

		return false;
	}

	// xfdesktop-application.c find_desktop_for_monitor
	private findDesktopForMonitor(monitor: XfwMonitor | undefined): XfceDesktop | null {
		if (!monitor) {
			console.error('find_desktop_for_monitor: assertion GDK_IS_MONITOR(monitor) failed');
			return null;
		}

		for (const desktop of this.desktops) {
			if (desktop.getXfwMonitor() === monitor) {
				return desktop;
			}
		}

		return null;
	}

	// xfdesktop-application.c find_active_desktop
	findActiveDesktop(): XfceDesktop | null {
		let desktop: XfceDesktop | null = null;

		// ENABLE_X11: the monitor under the pointer, absent (Broadway, like
		// Wayland, does not give an absolute pointer position).

		if (desktop === null && this.iconViewManager !== null) {
			desktop = this.iconViewManager.getFocusedDesktop() as XfceDesktop | null;
		}

		if (desktop === null) {
			for (const aDesktop of this.desktops) {
				if (aDesktop.isActive()) {
					desktop = aDesktop;
					break;
				}
			}
		}

		if (desktop === null) {
			const monitor = this.screen?.getMonitors()[0];
			desktop = this.findDesktopForMonitor(monitor);
		}

		if (desktop === null) {
			if (this.desktops.length) {
				desktop = this.desktops[0];
			}
		}

		return desktop;
	}

	// xfdesktop-application.c desktop_action_reload
	desktopActionReload(): void {
		// hold the app so it doesn't quit while we queue up a refresh
		this.hold();
		setTimeout(() => this.reloadIdleCb(), 0);
	}

	// xfdesktop-application.c desktop_action_primary_menu
	desktopActionPrimaryMenu(): void {
		const desktop = this.findActiveDesktop();
		if (desktop !== null) {
			this.popupRootMenu(desktop, 0, -1, -1, 0);
		}
	}

	// xfdesktop-application.c desktop_action_secondary_menu
	desktopActionSecondaryMenu(): void {
		const desktop = this.findActiveDesktop();
		if (desktop !== null) {
			this.popupSecondaryRootMenu(desktop, 0, -1, -1, 0);
		}
	}

	// xfdesktop-application.c desktop_action_next_background
	desktopActionNextBackground(): void {
		for (const desktop of [...this.desktops]) {
			desktop.cycleBackdrop();
		}
	}

	// xfdesktop-application.c xfdesktop_application_action_activated
	private actionActivated(name: string, parameter: unknown): void | Promise<void> {
		if (name === ACTION_RELOAD) {
			this.desktopActionReload();
		} else if (name === ACTION_NEXT) {
			this.desktopActionNextBackground();
		} else if (name === ACTION_MENU) {
			if (typeof parameter === 'boolean') {
				if (parameter) {
					this.desktopActionPrimaryMenu();
				} else {
					this.desktopActionSecondaryMenu();
				}
			}
		} else if (name === ACTION_ARRANGE) {
			if (this.iconViewManager !== null) {
				return this.iconViewManager.sortIcons('ascending', XfdesktopIconViewManagerSortFlags.AllDesktops).catch(this.reportError);
			}
		} else if (name === ACTION_QUIT) {
			if (this.sessionClient !== null) {
				void this.sessionClient.discard().catch(this.reportError);
			}

			this.sessionDie();
		} else if (name === ACTION_DEBUG) {
			if (typeof parameter === 'boolean') {
				this.options.debugSet?.(parameter);
			}
		} else {
			console.info("Unhandled action '" + name + "'");
		}
	}

	/** g_action_group_activate_action */
	activateAction(name: string, parameter?: boolean): void | Promise<void> {
		const action = this.actions.get(name);
		if (!action) {
			console.warn("g_action_group_activate_action: action '" + name + "' is not in the action group");
			return;
		}
		if ((action.parameterType === null) !== (parameter === undefined)) {
			console.error("g_simple_action_activate: assertion parameter type for '" + name + "' failed");
			return;
		}
		return this.actionActivated(name, parameter);
	}

	/** GActionGroup list_actions, for the org.gtk.Actions export. */
	listActions(): { name: string; parameterType: string }[] {
		return [...this.actions].map(([name, action]) => ({ name, parameterType: action.parameterType ?? '' }));
	}

	// xfdesktop-application.c xfdesktop_handle_quit_signals
	handleQuitSignals(_sig: number): void {
		this.sessionDie();
	}

	/** The process receives a signal; the handlers xfce_posix_signal_handler_set_handler installed run. */
	deliverSignal(sig: number): boolean {
		const handler = this.signalHandlers.get(sig);
		if (!handler) return false;
		handler(sig);
		return true;
	}

	// xfdesktop-application.c accel_map_changed
	private accelMapChanged(): void {
		const actions = getDesktopActions(desktopActionFixup);

		if (this.accelGroup !== null) {
			xfceGtkAccelGroupDisconnectActionEntries(this.accelGroup, actions);
		} else {
			this.accelGroup = new GtkAccelGroup();
		}

		xfceGtkAccelGroupConnectActionEntries(this.accelGroup, actions, this);
	}

	// xfdesktop-application.c xfdesktop_application_startup
	private startup(): void {
		if (this.args!.hasRemoteOnlyCommand) {
			this.printerr(PACKAGE + ' is not running\n');
			throw new XfdesktopExit(1);
		}

		this.args = null;

		// chain up: GtkApplication startup initializes GTK in the view.

		this.options.keyboardShortcuts?.init();

		this.accelMapChanged();
		this.accelMapHandler = GtkAccelMap.get().connect('changed', () => this.accelMapChanged(), { after: true });

		// ENABLE_X11: wait for a window manager, absent.
		// directly launch
		this.start();
	}

	// xfdesktop-application.c xfdesktop_application_theme_changed runs in the
	// view (xfdesktop.view.ts updateTheme): the CSS providers are the view's.

	// xfdesktop-application.c desktop_destroyed
	private desktopDestroyed(desktop: XfceDesktop): void {
		this.removeWindow(desktop);
		this.monitors.delete(desktop.getXfwMonitor());
		this.desktops = this.desktops.filter(item => item !== desktop);
	}

	// xfdesktop-application.c create_desktop
	private createDesktop(monitor: XfwMonitor): XfceDesktop {
		const screenNum = 0;
		const propertyPrefix = '/backdrop/screen' + screenNum + '/';
		const desktop = new XfceDesktop({
			screen: this.gdkscreen!, monitor, channel: this.channel, 'property-prefix': propertyPrefix,
			'backdrop-manager': this.backdropManager!, services: this.services, send: this.options.send,
		});

		this.addWindow(desktop);
		const handlers = [
			desktop.connect('destroy', () => this.desktopDestroyed(desktop)),
		];

		desktop.addAccelGroup(this.accelGroup!);
		// gtk_widget_add_events (GDK_BUTTON_PRESS_MASK | GDK_BUTTON_RELEASE_MASK)
		handlers.push(
			desktop.connect('button-press-event', (_widget, event: XfceDesktopEvent) => this.xfceDesktopButtonPressEvent(desktop, event)),
			desktop.connect('button-release-event', (_widget, event: XfceDesktopEvent) => this.xfceDesktopButtonReleaseEvent(desktop, event)),
			desktop.connect('popup-menu', () => this.xfceDesktopPopupMenu(desktop)),
			desktop.connect('delete-event', () => this.xfceDesktopDeleteEvent()),
		);
		bootMark('xfdesktop:button-press-connected');
		this.desktopHandlers.set(desktop, handlers);

		if (this.options.windowing === 'x11') {
			// hook into the scroll event so we can forward it to the window
			// manager: scroll_cb, whose only body is ENABLE_X11 (absent).
		}

		desktop.showAll();

		return desktop;
	}

	// xfdesktop-application.c add_monitor_desktop
	private addMonitorDesktop(monitor: XfwMonitor): void {
		if (!this.monitors.has(monitor)) {
			const desktop = this.createDesktop(monitor);
			this.desktops = [...this.desktops, desktop];
			this.monitors.set(monitor, desktop);

			if (this.iconViewManager !== null) {
				this.iconViewManager.desktopAdded(desktop);
			}
		}
	}

	// xfdesktop-application.c remove_monitor_desktop
	private removeMonitorDesktop(monitor: XfwMonitor): void {
		const desktop = this.monitors.get(monitor);
		if (desktop !== undefined) {
			if (this.iconViewManager !== null) {
				this.iconViewManager.desktopRemoved(desktop);
			}

			desktop.destroy();

			if (this.desktops.includes(desktop)) throw Error('assertion failed: (g_list_find(app->desktops, desktop) == NULL)');
			if (this.monitors.has(monitor)) throw Error('assertion failed: (!g_hash_table_contains(app->monitors, monitor))');
		}
	}

	// xfdesktop-application.c handle_new_mirror_sets
	// For each mirror set, we ensure the first monitor in the set is shown,
	// and the rest are hidden.
	private handleNewMirrorSets(mirrorSets: XfwMonitor[][]): void {
		for (const mirrorSet of mirrorSets) {
			const preferredMonitor = mirrorSet[0];
			if (preferredMonitor === undefined) throw Error('assertion failed: (preferred_monitor != NULL)');
			this.addMonitorDesktop(preferredMonitor);

			for (const hiddenMonitor of mirrorSet.slice(1)) {
				this.removeMonitorDesktop(hiddenMonitor);
			}
		}
	}

	// xfdesktop-application.c build_monitor_mirror_sets
	private buildMonitorMirrorSets(): XfwMonitor[][] {
		return buildMonitorMirrorSets(this.screen!.getMonitors());
	}

	// xfdesktop-application.c handle_monitors_changed
	private handleMonitorsChanged(): void {
		const manager = this.iconViewManager;

		if (manager !== null) {
			manager.freeze();
		}

		// Release obsolete assignments before selecting replacement layouts, but
		// defer redistribution and new-view attachment until assignments settle.
		const currentMonitors = this.screen!.getMonitors();
		const desktopMonitors = [...this.monitors.keys()];
		for (const monitor of desktopMonitors) {
			if (!currentMonitors.includes(monitor)) {
				this.removeMonitorDesktop(monitor);
			}
		}

		const mirrorSets = this.buildMonitorMirrorSets();
		this.handleNewMirrorSets(mirrorSets);

		if (manager !== null) {
			manager.thaw();
		}
	}

	// xfdesktop-application.c monitor_changed_idled
	private monitorChangedIdled(): boolean {
		for (const [desktop, monitor] of [...this.changedMonitors]) {
			this.backdropManager!.monitorChanged(monitor);
			desktop.monitorChanged(monitor);
		}

		this.changedMonitors.clear();
		this.changedMonitorsIdleId = 0;

		return false;
	}

	private lastMonitorChangedAt = 0;

	// xfdesktop-application.c monitor_changed
	private monitorChanged(monitor: XfwMonitor): void {
		// Since we may get several property notify events for different
		// properties in quick succession (or continuous resize frames while
		// dragging the browser window), coalesce and debounce so we don't keep
		// reloading the backdrop over and over.

		for (const desktop of this.desktops) {
			const aMonitor = desktop.getXfwMonitor();
			if (aMonitor === monitor) {
				this.changedMonitors.set(desktop, monitor);
				break;
			}
		}

		const now = Date.now();
		const burst = now - this.lastMonitorChangedAt < 100;
		this.lastMonitorChangedAt = now;
		if (this.changedMonitorsIdleId !== 0) {
			if (!burst) return;
			clearTimeout(this.changedMonitorsIdleId);
		}
		this.changedMonitorsIdleId = setTimeout(() => this.monitorChangedIdled(), burst ? 40 : 0);
	}

	// xfdesktop-application.c screen_monitor_added
	private screenMonitorAdded(monitor: XfwMonitor): void {
		const handlers = this.monitorHandlers.get(monitor) ?? [];
		for (const name of ['notify::logical-geometry', 'notify::physical-geometry', 'notify::scale', 'notify::is-primary']) {
			handlers.push(monitor.connect(name, () => this.monitorChanged(monitor)));
		}
		this.monitorHandlers.set(monitor, handlers);

		this.handleMonitorsChanged();
	}

	// xfdesktop-application.c screen_monitor_removed
	private screenMonitorRemoved(monitor: XfwMonitor): void {
		for (const id of this.monitorHandlers.get(monitor) ?? []) monitor.disconnect(id);
		this.monitorHandlers.delete(monitor);
		// Reconciliation owns removal so redistribution cannot precede its scope.
		this.handleMonitorsChanged();
	}

	// xfdesktop-application.c xfdesktop_application_start
	private start(): void {
		const windowing = this.options.windowing ?? 'broadway';
		if (windowing === 'wayland') {
			// ENABLE_WAYLAND is absent.
			console.error('xfdesktop was not built with Wayland support');
			throw new XfdesktopExit(1);
		}

		this.screen = xfwScreenGetDefault(this.services);

		// gtk_settings notify::gtk-theme-name and the first theme_changed run
		// in the view (xfdesktop.view.ts), which owns the CSS providers.

		this.gdkscreen = new GdkScreen();

		// ENABLE_X11: the desktop manager selection, absent.

		// setup the session management options
		this.sessionClient = this.options.sessionClientNew?.() ?? new XfceSessionClient({
			bus: this.services.bus, env: this.services.env, fs: this.services.fs, prgname: PACKAGE, pid: this.options.pid,
			exit: status => { void this.options.exit?.(status); }, reportError: this.reportError,
		});
		// The client's methods are serialized promises; the signal handlers
		// below never await them.
		void this.sessionClient.setRestartStyle('immediately');
		void this.sessionClient.setPriority(XfceSessionClientPriority.Desktop);
		void this.sessionClient.setDesktopFile('/usr/share/xfce4/applications/xfdesktop.desktop');
		this.sessionClient.connect('replaced', () => this.sessionReplaced());
		this.sessionClient.connect('quit', () => this.sessionDie());

		void this.sessionClient.connectToSessionManager().then(connected => {
			if (!connected.ok && connected.error) {
				this.printerr('Failed to connect to session manager: ' + connected.error + '\n');
			}
		}, this.reportError);

		if (this.channel !== null) {
			this.options.migrateBackdropSettings?.(this.channel);
		}

		this.backdropManager = this.options.backdropManagerNew?.(this.screen, this.channel!)
			?? xfdesktopBackdropManagerNew(this.services, this.screen, this.channel!);

		this.options.desktopMenu.init(this.channel ?? undefined);
		this.options.windowListMenu.init(this.channel ?? undefined);

		for (const monitor of [...this.screen.getMonitors()]) {
			this.screenMonitorAdded(monitor);
		}

		this.screenHandlers.push(
			this.screen.connect('monitor-added', (_screen, monitor: XfwMonitor) => this.screenMonitorAdded(monitor)),
			this.screen.connect('monitor-removed', (_screen, monitor: XfwMonitor) => this.screenMonitorRemoved(monitor)),
		);

		if (this.desktops.length === 1) {
			this.desktops[0].setIsActive(true);
		}

		if (this.channel !== null) {
			this.iconStyleBinding = xfconfGPropertyBind(this.channel, DESKTOP_ICONS_STYLE_PROP, 'int', this, 'icon-style');
		}
		if (this.iconStyle === -1) {
			const iconStyle = this.channel?.getCached<number>(DESKTOP_ICONS_STYLE_PROP, ICON_STYLE_DEFAULT) ?? ICON_STYLE_DEFAULT;
			this.setIconStyle(iconStyle);
		}

		// Put a hold on the app, because at times we may have no monitors
		// (suspend/resume, etc.), which will cause us to destroy all our
		// toplevels, which will cause GApplication to quit.
		this.hold();

		// hook up to the different quit signals. Port disposal is SIGTERM.
		for (const sig of [SIGHUP, SIGINT, SIGTERM]) this.signalHandlers.set(sig, value => this.handleQuitSignals(value));
	}

	// xfdesktop-application.c xfdesktop_application_shutdown
	private shutdown(): void {
		if (this.activeRootMenu !== null) {
			this.options.send('desktop-menu-deactivate', this.activeRootMenu.serial);
			this.activeRootMenu = null;
		}

		// ENABLE_X11: cancel_wait_for_wm and compat properties, absent.

		if (this.channel !== null) {
			this.options.desktopMenu.cleanup(this.channel);
			this.options.windowListMenu.cleanup(this.channel);
			this.channel = null;
		}

		// The translated managers still need the live desktop monitor while
		// freeing their holders and persisting icon positions.
		this.disposeIconViewManager();
		this.monitors.clear();
		// Do this carefully, since desktop_destroy will remove each
		// desktop from the list as it's destroyed
		for (const desktop of [...this.desktops]) {
			desktop.destroy();
		}
		if (this.desktops.length) throw Error('assertion failed: (app->desktops == NULL)');

		if (this.screen !== null) {
			for (const id of this.screenHandlers.splice(0)) this.screen.disconnect(id);
			for (const [monitor, ids] of this.monitorHandlers) for (const id of ids) monitor.disconnect(id);
			this.monitorHandlers.clear();
			xfwScreenReleaseDefault(this.services.windows);
			this.screen = null;
		}

		// xfconf_shutdown: the channel belongs to the program's xfconf client.

		if (this.sessionClient !== null) {
			this.sessionClient.dispose();
			this.sessionClient = null;
		}

		// HAVE_LIBNOTIFY: xfdesktop_notify_uninit, absent.

		// chain up
	}

	// xfdesktop-application.c xfdesktop_application_handle_local_options.
	// Returns the exit status, or -1 to continue.
	private handleLocalOptions(options: ReadonlyMap<string, boolean>): number {
		const args = this.args!;
		args.version = checkBoolOption(options, OPTION_VERSION, false);

		// Print the version info and exit
		if (args.version) {
			// VERSION_FULL (meson project version), xfce_version_string
			// (libxfce4util 4.21.0), the GTK the wasm build used, COPYRIGHT_YEAR
			// and PACKAGE_BUGREPORT from the reference meson.build.
			this.print('This is ' + PACKAGE + ' version 4.21.1, running on Xfce 4.21.0.\n');
			this.print('Built with GTK+ 3.24.53, linked with GTK+ 3.24.53.');
			this.print('\n\n');
			this.print('Copyright (c) 2004-2026\n');
			this.print('\tThe Xfce development team. All rights reserved.\n\n');
			this.print('Please report bugs to <https://gitlab.xfce.org/xfce/xfdesktop/-/issues>.');
			this.print('\n\n');
			this.print('Build options:\n');
			this.print('    Desktop Menu:        enabled\n');
			this.print('    Desktop Icons:       enabled\n');
			this.print('    Desktop File Icons:  enabled\n');

			return 0;
		}

		if (checkBoolOption(options, OPTION_QUIT, false)
			|| checkBoolOption(options, OPTION_RELOAD, false)
			|| checkBoolOption(options, OPTION_NEXT, false)
			|| checkBoolOption(options, OPTION_MENU, false)
			|| checkBoolOption(options, OPTION_WINDOWLIST, false)
			|| checkBoolOption(options, OPTION_ARRANGE, false)) {
			args.hasRemoteOnlyCommand = true;
		}

		// chain up: GApplication's default handle_local_options returns -1.
		return -1;
	}

	// xfdesktop-application.c handle_option
	private async handleOption(options: ReadonlyMap<string, boolean>): Promise<boolean> {
		const optionsToActions: [string, string, boolean, boolean][] = [
			[OPTION_QUIT, ACTION_QUIT, false, false],
			[OPTION_RELOAD, ACTION_RELOAD, false, false],
			[OPTION_NEXT, ACTION_NEXT, false, false],
			[OPTION_MENU, ACTION_MENU, true, true],
			[OPTION_WINDOWLIST, ACTION_MENU, true, false],
			[OPTION_ARRANGE, ACTION_ARRANGE, false, false],
			[OPTION_ENABLE_DEBUG, ACTION_DEBUG, true, true],
			[OPTION_DISABLE_DEBUG, ACTION_DEBUG, true, false],
		];

		for (const [optionName, actionName, hasArg, argValue] of optionsToActions) {
			if (checkBoolOption(options, optionName, false)) {
				await this.activateAction(actionName, hasArg ? argValue : undefined);
				return true;
			}
		}

		return false;
	}

	// xfdesktop-application.c xfdesktop_application_command_line
	async commandLine(argv: readonly string[], isRemote: boolean): Promise<number> {
		const options = parseLocalOptions(argv);

		if (!await this.handleOption(options) && isRemote) {
			this.printerr(PACKAGE + ' is already running');
			this.printerr('\n');
			return 1;
		}

		return 0;
	}

	/**
	 * g_application_run for the primary instance: local options, startup,
	 * then the command line. Returns the exit status when the run ends
	 * before the main loop (version, option errors), or -1 while running.
	 */
	run(argv: readonly string[]): number {
		let options: ReadonlyMap<string, boolean>;
		try {
			// g_option_context_parse: the added groups take their options first.
			for (const group of this.optionGroups) argv = group.parse(argv);
			options = parseLocalOptions(argv);
		} catch (error) {
			this.printerr((error instanceof Error ? error.message : String(error)) + '\n');
			return 1;
		}
		const status = this.handleLocalOptions(options);
		if (status >= 0) return status;
		this.startup();
		this.startedUp = true;
		void this.commandLine(argv, false).catch(this.reportError);
		return -1;
	}

	/** g_application_add_option_group */
	addOptionGroup(group: XfceSessionClientOptionGroup): void {
		this.optionGroups.push(group);
	}

	private readonly optionGroups: XfceSessionClientOptionGroup[] = [];

	/** g_application_hold */
	hold(): void {
		this.useCount++;
	}

	/** g_application_release: the run ends when the use count drops to zero. */
	release(): void {
		if (this.useCount === 0) {
			console.error('g_application_release: assertion use_count > 0 failed');
			return;
		}
		if (--this.useCount === 0) this.quit();
	}

	/** gtk_application_add_window holds the application per window. */
	private addWindow(desktop: XfceDesktop): void {
		this.windows.push(desktop);
		this.hold();
	}

	/** gtk_application_remove_window */
	private removeWindow(desktop: XfceDesktop): void {
		const index = this.windows.indexOf(desktop);
		if (index < 0) return;
		this.windows.splice(index, 1);
		for (const id of this.desktopHandlers.get(desktop) ?? []) desktop.disconnect(id);
		this.desktopHandlers.delete(desktop);
		this.release();
	}

	/** g_application_quit: the main loop returns, shutdown runs, the process exits. */
	quit(): void {
		if (this.quitting) return;
		this.quitting = true;
		this.finished = new Promise<void>(resolve => setTimeout(resolve, 0)).then(async () => {
			// A manager constructed during quit must release its live desktops
			// before shutdown destroys their monitor handles.
			await this.iconViewManagerReady;
			try {
				if (this.startedUp) this.shutdown();
			} finally {
				this.finalize();
			}
			await this.iconViewManagerReady;
			while (this.disposals.size) await Promise.all([...this.disposals]);
			await this.options.exit?.(0);
		});
	}

	/** Resolves once a requested quit has finished shutting down. */
	async whenFinished(): Promise<void> {
		await this.finished;
	}

	isQuitting(): boolean {
		return this.quitting;
	}

	// xfdesktop-application.c xfce_desktop_menu_destroy_idled: the view
	// destroys its menu widgets when it hides them.

	// xfdesktop-application.c xfce_desktop_menu_deactivated
	menuDeactivated(serial: number): void {
		if (this.activeRootMenu !== null && this.activeRootMenu.serial === serial) {
			const menu = this.activeRootMenu;
			this.activeRootMenu = null;
			menu.deactivate?.();
		}
		// g_idle_add (xfce_desktop_menu_destroy_idled, menu)
		setTimeout(() => this.options.send('desktop-menu-destroy', serial), 0);
	}

	/** A menu item was activated in the view: run its callback. */
	menuActivated(serial: number, action: string, time: number): void {
		const menu = this.activeRootMenu?.serial === serial ? this.activeRootMenu : null;
		if (menu === null) return;
		this.currentEventTime = time;
		// menu_populate appends Garcon items with their own action IDs. They
		// are not part of the icon manager's per-popup callback table.
		if (menu.activate && !action.startsWith('application:')) menu.activate(action, time);
		else this.options.iconBackend.activateMenuItem(action, menu.desktop, time);
	}

	// menu.c menu_populate as a PopulateMenuFunc
	private readonly menuPopulateFunc: PopulateMenuFunc = (menu, _scaleFactor) =>
		menuPopulate(menu, this.options.menuItems.applications(), this.options.desktopMenu.show, this.options.menuItems.applicationsIcon());

	// windowlist.c windowlist_populate as a PopulateMenuFunc
	private readonly windowlistPopulateFunc: PopulateMenuFunc = (menu, _scaleFactor) =>
		windowlistPopulate(menu, this.options.menuItems.windows(), this.options.windowListMenu.settings().show);

	// The latest do_menu_popup request (see doMenuPopup).
	private menuRequest = 0;

	// xfdesktop-application.c do_menu_popup
	private doMenuPopup(desktop: XfceDesktop, button: number, x: number, y: number, activateTime: number, populateFromIconView: boolean, populateFunc: PopulateMenuFunc): void {
		// do_menu_popup builds the menu while it pops it up. The port's menu
		// cache is built in the worker after the desktop first paints, and a
		// right-click before then found no menu and was dropped: the desktop
		// ignored right-clicks for 10 to 30 s after it appeared (2026-12-02).
		// Wait for the cache instead; a newer request replaces this one.
		const request = ++this.menuRequest;
		const items = this.options.menuItems;
		if (items.ready && items.whenReady && !items.ready()) {
			items.whenReady(() => {
				if (request === this.menuRequest) this.doMenuPopup(desktop, button, x, y, activateTime, populateFromIconView, populateFunc);
			});
			return;
		}
		let menu: MenuItem[] | null = null;
		let menuParent: string | null = null;
		let activate: ((action: string, time: number) => void) | undefined;
		let deactivate: (() => void) | undefined;

		this.deactivateActiveMenu();

		// gtk_widget_has_screen: the desktop always has the default screen.
		void desktop.getScreen();

		if (populateFromIconView && this.iconViewManager !== null) {
			const context = this.iconViewManager.getContextMenu(desktop, x, y);
			if (context !== null) {
				// A copy: populate appends to the menu it is given.
				menu = [...context.items];
				menuParent = context.menuParent;
				if (isActivatableContextMenu(context)) activate = context.activate;
				const shell = context as Partial<XfdesktopPopupMenu>;
				if (typeof shell.deactivate === 'function') deactivate = () => shell.deactivate!();
			}
		}

		menu = populateFunc(menu, desktop.getScaleFactor());

		if (menu !== null) {
			// gtk_menu_set_screen, gtk_menu_attach_to_widget (menu_parent or
			// the desktop), gtk_widget_show and the deactivate handler: the
			// view attaches the menu it builds from this description.

			// Per gtk_menu_popup's documentation "for conflict-resolve
			// initiation of concurrent requests for mouse/keyboard grab
			// requests." gtk_get_current_event_time is 0 outside an event.
			const serial = ++this.nextSerial;
			this.activeRootMenu = { serial, desktop, items: menu, activate, deactivate };
			const popup: DesktopMenuPopup = {
				serial, desktopId: desktop.id, menuParent: menuParent ?? desktop.id, items: menu, button, x, y, time: activateTime,
			};
			// xfce_gtk_menu_popup_until_mapped
			this.sendMenuPopup(popup, desktop.getScaleFactor());
		}
	}

	// gtk_menu_shell_deactivate of the menu still shown.
	private deactivateActiveMenu(): void {
		if (this.activeRootMenu !== null) {
			const menu = this.activeRootMenu;
			this.options.send('desktop-menu-deactivate', menu.serial);
			this.activeRootMenu = null;
			menu.deactivate?.();
		}
	}

	// The GtkImages of manager-built items load their GIcon from the theme
	// when the menu maps; the worker resolves them before the view builds it.
	private sendMenuPopup(popup: DesktopMenuPopup, scale: number): void {
		void resolveMenuIcons(popup.items as XfdesktopMenuItem[],
			async (name, size) => this.services.icons.lookup(name, size, scale, { gicon: true }).catch(() => undefined),
		).then(() => {
			if (this.activeRootMenu?.serial === popup.serial) this.options.send('desktop-menu-popup', popup as unknown as CloneValue);
		}, this.reportError);
	}

	// xfce_gtk_menu_popup_until_mapped for a menu a manager built (the
	// drop-ask menu): attached to its parent, at the pointer.
	popupMenu(menu: XfdesktopPopupMenu, button: number, time: number): void {
		this.deactivateActiveMenu();
		const desktop = (menu.menuParent !== null ? this.getDesktop(menu.menuParent) : undefined) ?? this.findActiveDesktop();
		if (!desktop) {
			menu.deactivate();
			return;
		}
		const serial = ++this.nextSerial;
		this.activeRootMenu = { serial, desktop, items: menu.items, activate: action => menu.activate(action), deactivate: () => menu.deactivate() };
		this.sendMenuPopup({ serial, desktopId: desktop.id, menuParent: menu.menuParent ?? desktop.id, items: menu.items, button, x: -1, y: -1, time }, desktop.getScaleFactor());
	}

	// xfdesktop-application.c popup_root_menu
	popupRootMenu(desktop: XfceDesktop, button: number, x: number, y: number, activateTime: number): void {
		this.doMenuPopup(desktop, button, x, y, activateTime, true, this.menuPopulateFunc);
	}

	// xfdesktop-application.c popup_secondary_root_menu
	popupSecondaryRootMenu(desktop: XfceDesktop, button: number, x: number, y: number, activateTime: number): void {
		this.doMenuPopup(desktop, button, x, y, activateTime, false, this.windowlistPopulateFunc);
	}

	// xfdesktop-application.c icon_view_active
	private iconViewActive(): boolean {
		return this.iconViewManager !== null;
	}

	// xfdesktop-application.c update_active_desktop
	private updateActiveDesktop(desktop: XfceDesktop): void {
		for (const aDesktop of this.desktops) {
			if (aDesktop !== desktop) {
				aDesktop.setIsActive(false);
			}
		}
		desktop.setIsActive(true);
	}

	// xfdesktop-application.c xfce_desktop_button_press_event
	private xfceDesktopButtonPressEvent(desktop: XfceDesktop, evt: XfceDesktopEvent): boolean {
		bootMark('xfdesktop:button-press-event');
		this.currentEventTime = evt.time ?? 0;
		const button = evt.button ?? 0;
		const state = evt.state ?? 0;

		this.updateActiveDesktop(desktop);
		// any later press replaces a menu popup still waiting for the cache
		this.menuRequest++;

		if (evt.type === 'button-press') {
			if (button === 3 || (button === 1 && (state & GDK_SHIFT_MASK))) {
				// no icons on the desktop, grab the focus and pop up the menu
				if (!this.iconViewActive() && !desktop.hasGrab()) {
					desktop.grabAdd();
				}

				this.popupRootMenu(desktop, button, Math.trunc(evt.x ?? 0), Math.trunc(evt.y ?? 0), evt.time ?? 0);
				return true;
			} else if (button === 2 || (button === 1 && (state & GDK_SHIFT_MASK) && (state & GDK_CONTROL_MASK))) {
				// always grab the focus and pop up the menu
				if (!this.iconViewActive() && !desktop.hasGrab()) {
					desktop.grabAdd();
				}

				this.popupSecondaryRootMenu(desktop, button, Math.trunc(evt.x ?? 0), Math.trunc(evt.y ?? 0), evt.time ?? 0);
				return true;
			}
		}

		return false;
	}

	// xfdesktop-application.c xfce_desktop_button_release_event
	private xfceDesktopButtonReleaseEvent(desktop: XfceDesktop, _evt: XfceDesktopEvent): boolean {
		desktop.grabRemove();

		return false;
	}

	// xfdesktop-application.c xfce_desktop_popup_menu
	// This function gets called when the user presses the menu key on the
	// keyboard. Or Shift+F10 or whatever key binding the user has chosen.
	// gtk_get_current_event is the key press, not a button event.
	private xfceDesktopPopupMenu(desktop: XfceDesktop): boolean {
		this.updateActiveDesktop(desktop);

		const button = 0;
		const x = -1;
		const y = -1;
		const etime = 0;

		this.popupRootMenu(desktop, button, x, y, etime);

		return true;
	}

	// xfdesktop-application.c xfce_desktop_delete_event
	private xfceDesktopDeleteEvent(): boolean {
		this.sessionLogout();
		return true;
	}

	// xfdesktop-application.c xfdesktop_application_set_icon_style
	private setIconStyle(style: number): void {
		if (!(style <= XfceDesktopIconStyle.Files)) {
			console.error('xfdesktop_application_set_icon_style: assertion style <= XFCE_DESKTOP_ICON_STYLE_FILES failed');
			return;
		}

		if (style === this.iconStyle) {
			return;
		}

		this.iconStyle = style;

		// FIXME: probably should ensure manager actually got freed and any
		// icon view instances are no longer present as children
		this.disposeIconViewManager();

		const construct = () => ({
			screen: this.services, channel: this.channel!, accelGroup: this.accelGroup!, backdropManager: this.backdropManager!,
			desktops: this.desktops, dialogs: this as XfdesktopDialogRunner, backend: this.options.iconBackend,
			createIconView: (desktop: XfceDesktopHandle) => this.createIconView(desktop),
			createIconViewHolder: (desktop: XfceDesktopHandle, iconView: XfdesktopIconViewHandle) => this.createIconViewHolder(desktop, iconView),
			menuIcon: (iconNames: readonly string[]) => this.menuIconLookup(iconNames),
		});
		switch (this.iconStyle) {
			case XfceDesktopIconStyle.None:
				// nada
				break;

			case XfceDesktopIconStyle.Windows:
				this.prefetchMenuIcons();
				this.iconViewManager = xfdesktopWindowIconManagerNew(construct());
				break;

			case XfceDesktopIconStyle.Files: {
				const desktopPath = this.options.desktopDirectory;
				const fileIcons = this.options.fileIcons;
				if (!fileIcons) {
					this.iconViewManager = xfdesktopFileIconManagerNew(construct(), desktopPath);
					break;
				}
				const token = this.iconViewManagerToken;
				this.iconViewManagerReady = newFileIconManager({
					services: this.services, channel: this.channel!, accelGroup: this.accelGroup!,
					backdropManager: this.backdropManager!, desktops: this.desktops, dialogs: this,
					folder: desktopPath, templatesDir: fileIcons.templatesDir, fileUtils: fileIcons.fileUtils, mime: fileIcons.mime,
					promptHost: this.filePromptHost(fileIcons.mime),
					createIconView: desktop => new XfdesktopFileIconViewProxy({
						monitorId: desktop.id, channel: this.channel!,
						send: message => this.options.send(ICON_VIEW_MESSAGE, message as unknown as CloneValue),
					}),
					createIconViewHolder: (desktop, iconView) => this.createIconViewHolder(desktop, iconView),
					eventTime: () => this.currentEventTime,
					reportError: this.reportError,
				}).then(async handle => {
					if (token !== this.iconViewManagerToken || this.quitting) {
						await handle.disposeAsync().catch(this.reportError);
						return;
					}
					this.fileIconHandle = handle;
					this.iconViewManager = handle.manager;
				}, this.reportError);
				break;
			}

			default:
				console.error('Unusable XfceDesktopIconStyle: ' + this.iconStyle + '.  Unable to display desktop icons.');
				break;
		}

		for (const desktop of this.desktops) {
			desktop.queueDraw();
		}
		// The existing icon code draws per style; the adapters refresh it.
		this.options.iconBackend.queueRefresh();
	}

	// GTK_ICON_SIZE_MENU (16px) icons for build_root_context_menu and the
	// window action menu, which look them up synchronously. The window
	// manager's g_object_new has no async step, so the names are prefetched
	// into this cache and a name not yet resolved shows no image until then.
	private readonly menuIcons = new Map<string, MenuIcon>();
	private static readonly windowMenuIconNames: readonly string[] = [
		'org.xfce.appfinder', 'system-run', 'view-sort-ascending', 'go-next', 'preferences-desktop-wallpaper',
		'window-minimize-symbolic', 'window-minimize-symbolic.symbolic', 'window-minimize', 'xfce-wm-minimize',
		'window-maximize-symbolic', 'window-maximize-symbolic.symbolic', 'window-maximize', 'xfce-wm-maximize',
		'window-close-symbolic', 'window-close-symbolic.symbolic', 'window-close',
	];

	// gtk_icon_theme_choose_icon_for_scale over a GThemedIcon: the first name
	// the theme has, from the prefetched cache.
	private menuIconLookup(iconNames: readonly string[]): MenuIcon | undefined {
		for (const name of iconNames) {
			const icon = this.menuIcons.get(name);
			if (icon) return icon;
		}
		return undefined;
	}

	private prefetchMenuIcons(): void {
		const scale = Math.max(1, Math.round(this.services.display.monitors().find(monitor => monitor.primary)?.scale ?? 1));
		for (const name of XfdesktopApplication.windowMenuIconNames) {
			void this.services.icons.lookup(name, 16, scale, { gicon: true }).then(icon => {
				if (icon) this.menuIcons.set(name, { url: icon.url, symbolic: icon.symbolic ?? false });
			}).catch(() => undefined);
		}
	}

	/**
	 * g_object_new (XFDESKTOP_TYPE_ICON_VIEW, "channel", channel, ...), as
	 * both managers' create_icon_view call it: the worker proxy, whose
	 * widget half the view builds from the ICON_VIEW_MESSAGE stream.
	 */
	createIconView(desktop: XfceDesktopHandle): XfdesktopIconViewProxy {
		return new XfdesktopIconViewProxy({
			monitorId: desktop.id, channel: this.channel!,
			send: message => this.options.send(ICON_VIEW_MESSAGE, message as unknown as CloneValue),
		});
	}

	// xfdesktop-icon-view-holder.c xfdesktop_icon_view_holder_new (screen,
	// desktop, icon_view, accel_group), on the application's XfwScreen.
	createIconViewHolder(desktop: XfceDesktopHandle, iconView: XfdesktopIconViewHandle): XfdesktopIconViewHolderHandle {
		return xfdesktopIconViewHolderNew(this.screen!, desktop, iconView, this.accelGroup!);
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_sort_icons,
	// the dialog half: gtk_dialog_new_with_buttons (Arrange Icons) and
	// gtk_dialog_run, which the view runs and answers.
	async confirmArrangeIcons(): Promise<{ accepted: boolean; doNotAskAgain: boolean }> {
		const serial = ++this.nextSerial;
		// g_themed_icon_new ("dialog-question") at GTK_ICON_SIZE_DIALOG (48)
		const icon = await this.services.icons.lookup('dialog-question', 48).catch(() => undefined);
		const request: DesktopDialogRequest = { serial, kind: 'arrange-icons', icon: icon?.url };
		return new Promise(resolve => {
			this.dialogs.set(request.serial, {
				request,
				resolve: response => resolve({ accepted: response.response === GTK_RESPONSE_ACCEPT, doNotAskAgain: response.doNotAskAgain === true }),
			});
			this.options.send('desktop-dialog', request as unknown as CloneValue);
		});
	}

	dialogResponse(response: DesktopDialogResponse): void {
		const dialog = this.dialogs.get(response.serial);
		if (!dialog) return;
		this.dialogs.delete(response.serial);
		dialog.resolve(response);
	}

	private runDialog(request: DesktopDialogRequest): Promise<DesktopDialogResponse> {
		return new Promise(resolve => {
			this.dialogs.set(request.serial, { request, resolve });
			this.options.send('desktop-dialog', request as unknown as CloneValue);
		});
	}

	private async dialogIcon(name: string): Promise<string | undefined> {
		return (await this.services.icons.lookup(name, 48).catch(() => undefined))?.url;
	}

	// xfce_message_dialog (parent, title, icon, primary, secondary, buttons):
	// gtk_dialog_run in the view, resolving with the response id.
	async messageDialog(parent: XfceDesktopHandle | null, dialog: XfceMessageDialogDescription): Promise<number> {
		const serial = ++this.nextSerial;
		const [icon, buttons] = await Promise.all([
			this.dialogIcon(dialog.iconName),
			Promise.all(dialog.buttons.map(async button => ({
				label: button.label, response: button.response,
				...(button.iconName !== null ? { icon: (await this.services.icons.lookup(button.iconName, 16).catch(() => undefined))?.url } : {}),
			}))),
		]);
		const response = await this.runDialog({
			serial, kind: 'message', parent: parent?.id ?? null, title: dialog.title, icon,
			primary: dialog.primary, secondary: dialog.secondary, buttons,
		});
		return response.response;
	}

	// The monitor chooser begin_create_icon_view shows (gtk_widget_show_all,
	// not run): onResponse runs at most once, never after destroy.
	showMonitorChooser(description: XfdesktopMonitorChooserDescription, onResponse: (response: XfdesktopMonitorChooserResponse) => void): XfdesktopMonitorChooserDialog {
		const serial = ++this.nextSerial;
		let destroyed = false;
		const { transientFor, ...fields } = description;
		void this.dialogIcon(description.iconName).then(icon => {
			if (destroyed) return;
			return this.runDialog({ ...fields, serial, kind: 'monitor-chooser', parent: transientFor.id, icon }).then(response => {
				if (destroyed) return;
				destroyed = true;
				onResponse({ response: response.response, selectMonitor: response.selectMonitor === true, selectedRow: response.selectedRow ?? null });
			});
		}).catch(this.reportError);
		return {
			destroy: () => {
				if (destroyed) return;
				destroyed = true;
				if (this.dialogs.delete(serial)) this.options.send('desktop-dialog-destroy', serial);
			},
		};
	}

	// show_editable_file_create_dialog's gtk_dialog_run, in the view.
	private filePromptHost(mime: ContentTypeHierarchy): FileCreatePromptHost {
		const exists = async (path: string) => {
			try { await this.services.fs.stat(path); return true; }
			catch (error) {
				if (error instanceof Error && ((error as Error & { code?: string }).code === 'ENOENT' || /ENOENT|no such file|not found/i.test(error.message))) return false;
				throw error;
			}
		};
		return {
			exists,
			stat: path => this.services.fs.stat(path),
			contentTypes: mime,
			showEditableFileCreateDialog: async (request: EditableFileCreateDialogRequest) => {
				const [icon, errorIcon] = await Promise.all([
					resolveThemedIcon(this.services.icons, request.icon),
					this.dialogIcon('dialog-error'),
				]);
				const token = ++this.nextPromptToken;
				return new Promise<string | null>(resolve => {
					this.prompts.set(token, resolve);
					const prompt: DesktopPromptRequest = {
						token, title: request.title, icon, prompt: request.prompt, prefill: request.prefill,
						parent: request.parent, errorPrimaryText: request.errorPrimaryText, errorIcon,
					};
					this.options.send('desktop-prompt-template', prompt as unknown as CloneValue);
				});
			},
		};
	}

	/** The view answered a create prompt: the entered name, or null on cancel. */
	promptResponse(token: number, value: string | null): void {
		const resolve = this.prompts.get(token);
		if (!resolve) return;
		this.prompts.delete(token);
		resolve(value);
	}

	/** Resolves once the icon view manager of the current style is constructed. */
	async whenIconViewManagerReady(): Promise<void> {
		await this.iconViewManagerReady;
	}

	getFileIconManagerHandle(): FileIconManagerHandle | null {
		return this.fileIconHandle;
	}

	/** The view (re)started: replay what GTK would redraw on expose. */
	viewReady(): void {
		for (const desktop of this.desktops) desktop.redraw();
		for (const dialog of this.dialogs.values()) this.options.send('desktop-dialog', dialog.request as unknown as CloneValue);
	}

	/**
	 * The icon view's own menu (the existing view code) chose Arrange Desktop
	 * Icons on a desktop: the press that opened it made that desktop active
	 * (update_active_desktop), then the manager's menu callback runs.
	 */
	iconViewMenuArrange(desktop: XfceDesktop): void {
		this.updateActiveDesktop(desktop);
		const manager = this.iconViewManager;
		if (manager !== null && hasMenuArrangeIcons(manager)) void manager.menuArrangeIcons().catch(this.reportError);
	}

	getDesktops(): readonly XfceDesktop[] {
		return this.desktops;
	}

	getDesktop(id: string): XfceDesktop | undefined {
		return this.desktops.find(desktop => desktop.id === id);
	}

	getBackdropManager(): XfdesktopBackdropManager | null {
		return this.backdropManager;
	}

	getIconViewManager(): XfdesktopIconViewManager | null {
		return this.iconViewManager;
	}

	getAccelGroup(): GtkAccelGroup | null {
		return this.accelGroup;
	}
}

/** Response ids the view sends back. */
export const DialogResponse = { Accept: GTK_RESPONSE_ACCEPT, Cancel: GTK_RESPONSE_CANCEL, None: GTK_RESPONSE_NONE } as const;

// xfdesktop-backdrop-manager.c xfdesktop_backdrop_manager_new (screen,
// channel). The XfwScreen the manager reads is the display's monitors, the
// guest file system and the screen's XfwWorkspaceManager, whose workspaces
// carry xfw_workspace_get_number for find_workspace_by_number.
export function xfdesktopBackdropManagerNew(services: PlatformServices, screen: XfwScreen, channel: XfconfChannel): XfdesktopBackdropManager {
	return new XfdesktopBackdropManager({ display: services.display, fs: services.fs, windows: screen.getWorkspaceManager() }, channel);
}

// xfdesktop-application.c desktop_action_fixup
export function desktopActionFixup(entry: XfceGtkActionEntry): void {
	switch (entry.id) {
		case XfceDesktopActions.Reload:
		case XfceDesktopActions.ReloadAlt1:
		case XfceDesktopActions.ReloadAlt2:
			entry.callback = app => (app as XfdesktopApplication).desktopActionReload();
			break;
		case XfceDesktopActions.PopupPrimaryMenu:
		case XfceDesktopActions.PopupPrimaryMenuAlt1:
			entry.callback = app => (app as XfdesktopApplication).desktopActionPrimaryMenu();
			break;
		case XfceDesktopActions.PopupSecondaryMenu:
		case XfceDesktopActions.PopupSecondaryMenuAlt1:
			entry.callback = app => (app as XfdesktopApplication).desktopActionSecondaryMenu();
			break;
		case XfceDesktopActions.NextBackground:
			entry.callback = app => (app as XfdesktopApplication).desktopActionNextBackground();
			break;
		default:
			throw Error('g_assert_not_reached: desktop action ' + entry.id);
	}
}

// xfdesktop-application.c mirror_set_monitors_compare
// A monitor is "better" if it is primary. If there are no primary
// monitors, a monitor is "better" if it has a larger logical pixel area.
// Upstream computes b_area from a_geom, so two non-primary monitors always
// compare equal; that is kept.
export function mirrorSetMonitorsCompare(a: XfwMonitor, b: XfwMonitor): number {
	if (a.isPrimary()) {
		return -1;
	} else if (b.isPrimary()) {
		return 1;
	} else {
		const aGeom = a.getLogicalGeometry();
		const aArea = aGeom.width * aGeom.height;

		void b.getLogicalGeometry();
		const bArea = aGeom.width * aGeom.height;

		return Math.min(1, Math.max(-1, bArea - aArea));
	}
}

// GLib glib/glist.c g_list_sort (g_list_sort_real): a top-down merge sort
// that takes from the left run while compare (l1, l2) <= 0. The comparator
// above is not a consistent order (two primaries both answer -1), so the
// merge order matters.
export function gListSort<T>(list: readonly T[], compare: (a: T, b: T) => number): T[] {
	if (list.length <= 1) return [...list];
	// g_list_sort_real splits after the slow pointer of a 2x fast walk,
	// which leaves floor (n / 2) elements on the left.
	const middle = Math.floor(list.length / 2);
	const left = gListSort(list.slice(0, middle), compare);
	const right = gListSort(list.slice(middle), compare);
	const result: T[] = [];
	let i = 0;
	let j = 0;
	while (i < left.length && j < right.length) {
		if (compare(left[i], right[j]) <= 0) result.push(left[i++]);
		else result.push(right[j++]);
	}
	while (i < left.length) result.push(left[i++]);
	while (j < right.length) result.push(right[j++]);
	return result;
}

// xfdesktop-application.c build_monitor_mirror_sets
export function buildMonitorMirrorSets(screenMonitors: readonly XfwMonitor[]): XfwMonitor[][] {
	const mirrorSets: XfwMonitor[][] = [];

	// First we build a list of "mirror sets". This is a list of lists. Each
	// list contains a series of monitors that mirror each other. If a
	// monitor has no mirror, it will be the only monitor in the list.
	let monitors = [...screenMonitors];
	while (monitors.length) {
		const monitor = monitors[0];
		const curMirrorSet = [monitor];

		const geom = monitor.getLogicalGeometry();

		let remaining = monitors.slice(1);

		for (const aMonitor of [...remaining]) {
			const aGeom = aMonitor.getLogicalGeometry();

			// We define a mirror as two monitors with the same x & y
			// coordinates. It's possible that someone could set up a
			// geometry where monitors overlap, but not with the same x & y
			// coordinates. But I think we are just not going to handle that
			// situation, in which case things will just be broken, and
			// that's life.
			if (aGeom.x === geom.x && aGeom.y === geom.y) {
				remaining = remaining.filter(item => item !== aMonitor);
				curMirrorSet.push(aMonitor);
			}
		}

		mirrorSets.push(curMirrorSet);

		monitors = remaining;
	}

	// Now we sort each mirror set to decide which monitor in the mirror set
	// is the one that gets an XfceDesktop associated with it. That monitor
	// will be placed first in that mirror set.
	for (let i = 0; i < mirrorSets.length; i++) {
		mirrorSets[i] = gListSort(mirrorSets[i], mirrorSetMonitorsCompare);
	}

	return mirrorSets;
}
