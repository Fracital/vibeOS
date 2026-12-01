// xfce4-panel e801d6e2, libxfce4panel/xfce-panel-plugin.c and xfce-panel-plugin.h.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. XfcePanelPlugin is a GtkEventBox in C. Here it is a
// DOM-free GObject so the shell Worker and the view can both hold one: the
// widget parts it touches (size request, style classes, widget name, the
// right-click GtkMenu, focus) are fields or injected adapters the view
// realizes. GObject class_init, get/set_property, dispose and finalize map to
// the constructor, getProperty/setProperty overrides and dispose().
import { GObject, type SignalHandler } from '../../../vgtk/object.ts';
import {
	GtkArrowType, XfcePanelPluginMode, XfceScreenPosition, type GtkOrientation,
	xfceScreenPositionIsBottom, xfceScreenPositionIsFloating, xfceScreenPositionIsLeft,
	xfceScreenPositionIsRight, xfceScreenPositionIsTop,
} from './libxfce4panel-enums.ts';
import {
	XfcePanelPluginProviderSignal, xfcePanelPluginProviderEmitSignal,
	type ProviderValue, type XfcePanelPluginProvider,
} from './provider.ts';
import {
	XfceResourceType, xfceResourceLookup, xfceResourceSaveLocation, type ResourceServices,
} from './xfce-resource.ts';

// xfce-panel-plugin.h:92, deducted from the row width for the icon size steps
export const XFCE_PANEL_PLUGIN_ICON_PADDING = 4;

// common/panel-private.h:74-83
const PANEL_PLUGIN_RELATIVE_PATH = 'xfce4/panel';
const panelPluginRcRelativePath = (name: string, id: number) => PANEL_PLUGIN_RELATIVE_PATH + '/' + name + '-' + id + '.rc';
const pluginsPropertyBase = (id: number) => '/plugins/plugin-' + id;

const enum PluginFlags {
	Disposed = 1 << 0,
	Constructed = 1 << 1,
	Realized = 1 << 2,
	ShowConfigure = 1 << 3,
	ShowAbout = 1 << 4,
}

export interface XfcePanelPluginConstructProperties {
	name?: string | null;
	'display-name'?: string | null;
	comment?: string | null;
	'unique-id'?: number;
	arguments?: readonly string[] | null;
	'dark-mode'?: boolean;
	small?: boolean;
	expand?: boolean;
	shrink?: boolean;
}

// One entry of the plugin right-click menu (xfce_panel_plugin_menu_get).
// Labels keep the GTK mnemonic marker (_); the view's menu items use it.
export type PanelPluginMenuEntry =
	| { kind: 'item'; id: string; label: string; icon?: string; visible: boolean; sensitive: boolean; activate?: () => void; submenu?: PanelPluginMenuEntry[] }
	| { kind: 'separator' }
	| { kind: 'custom'; item: GObject };

// The realized GtkMenu as the plugin sees it. The view adapter maps these to
// vgtk GtkMenu (gtk_menu_popup_at_*, gtk_widget_show/set_sensitive on the
// qdata items, gtk_menu_detach, gtk_widget_get_visible).
export interface PanelPluginMenuWidget extends GObject {
	popupAtPointer(event: PanelPluginButtonEvent | undefined): void;
	popupAtWidget(widget: unknown, widgetAnchor: MenuGravity, menuAnchor: MenuGravity, event: PanelPluginButtonEvent | undefined): void;
	setItemVisible?(id: string, visible: boolean): void;
	setItemSensitive?(id: string, sensitive: boolean): void;
	isVisible?(): boolean;
	detach?(): void;
	// gtk_menu_reposition (vgtk GtkMenu.reposition)
	reposition?(): void;
}

export interface PanelPluginMenu {
	entries: PanelPluginMenuEntry[];
	// g_object_set_qdata (menu, item_properties / item_about, item)
	properties?: Extract<PanelPluginMenuEntry, { kind: 'item' }>;
	about?: Extract<PanelPluginMenuEntry, { kind: 'item' }>;
	widget?: PanelPluginMenuWidget;
}

export type MenuGravity = 'north-west' | 'north-east' | 'south-west' | 'south-east';

// The GtkWindow of xfce_panel_plugin_popup_window as the plugin sees it: the
// window hints are GObject properties (type-hint, decorated, resizable,
// skip-taskbar-hint, skip-pager-hint, keep-above, sticky for gtk_window_stick),
// gtk_window_move is move, and "hide", "button-press-event" and
// "key-press-event" are its signals. A vgtk GtkWindow is one.
export interface PanelPluginPopupWindow extends GObject {
	show(): void;
	hide(): void;
	move(x: number, y: number): void;
}

// GdkEventKey of the popup window key handler: keyval as the DOM key name
// ('Escape' is GDK_KEY_Escape)
export interface PanelPluginPopupKeyEvent { key: string }

// The GDK half of xfce_panel_plugin_popup_window, realized by the view
// (xfce-panel-plugin.view.ts:panelPluginPopupHost).
export interface PanelPluginPopupHost {
	// gtk_widget_realize: the window gets its GdkWindow above the others
	realize(window: PanelPluginPopupWindow): void;
	// the measurements of xfce_panel_plugin_position_widget for the window at
	// widget (the plugin for null); undefined while the plugin has no window
	measure(window: PanelPluginPopupWindow, widget: unknown): PositionWidgetRequest | undefined;
	// gdk_seat_grab (GDK_SEAT_CAPABILITY_ALL, owner_events TRUE): the
	// gdk_seat_ungrab, or null when the grab failed
	seatGrab(window: PanelPluginPopupWindow): (() => void) | null;
	// gdk_window_get_effective_toplevel (gdk_device_get_window_at_position)
	// for a button event: the toplevel under the pointer, or null
	windowAtPosition(event: unknown): unknown;
}

// GdkEventButton fields the plugin reads. button uses GDK numbering (1-3).
export interface PanelPluginButtonEvent {
	button: number;
	ctrlKey: boolean;
	shiftKey: boolean;
	altKey: boolean;
	metaKey: boolean;
	clientX?: number;
	clientY?: number;
}

// xfce_dialog_confirm (libxfce4ui xfce-dialogs.c:423) request, answered by the view
export interface XfceDialogConfirmRequest {
	stockId: string;
	confirmLabel: string;
	secondaryText: string;
	primaryText: string;
}

export interface Rectangle { x: number; y: number; width: number; height: number }

// Inputs of xfce_panel_plugin_position_widget, measured by the view:
// gtk_widget_get_preferred_size (menu_widget), gtk_window_get_position
// (toplevel), gtk_widget_get_allocation (attach_widget) relative to the
// toplevel, and the geometry of the attach widget's monitor.
export interface PositionWidgetRequest {
	requisition: { width: number; height: number };
	toplevel: { x: number; y: number };
	allocation: Rectangle;
	monitor: Rectangle;
}

// xfce_panel_plugin_get_size and get_icon_size share this; panel-plugin.ts
// PanelPluginMetrics calls it for plugins not yet built on XfcePanelPlugin.
export function panelPluginRealSize(size: number, nrows: number): number {
	// always return a 'positive' size that makes sence
	return Math.max(16, size * nrows);
}

export function panelPluginIconSize(size: number, nrows: number, iconSize: number): number {
	// 0 is handled as 'automatic sizing'
	if (iconSize === 0) {
		const width = Math.trunc(panelPluginRealSize(size, nrows) / nrows);

		// Since symbolic icons are usually only provided in 16px we try to be
		// clever and use size steps; 1px button borders are assumed, so 4px are
		// deducted from the panel width to avoid clipping
		if (width < 16 + XFCE_PANEL_PLUGIN_ICON_PADDING) return 12;
		else if (width < 24 + XFCE_PANEL_PLUGIN_ICON_PADDING) return 16;
		else if (width < 32 + XFCE_PANEL_PLUGIN_ICON_PADDING) return 24;
		else if (width < 38 + XFCE_PANEL_PLUGIN_ICON_PADDING) return 32;
		else return width - XFCE_PANEL_PLUGIN_ICON_PADDING;
	}
	return iconSize;
}

const constructOnly = new Set(['name', 'display-name', 'comment', 'unique-id', 'arguments']);
const readOnly = new Set(['orientation', 'size', 'icon-size', 'screen-position', 'mode', 'nrows']);

export class XfcePanelPlugin extends GObject implements XfcePanelPluginProvider {
	// struct _XfcePanelPluginPrivate, initialized as in xfce_panel_plugin_init
	private readonly priv = {
		name: null as string | null,
		displayName: null as string | null,
		comment: null as string | null,
		uniqueId: -1,
		propertyBase: null as string | null,
		arguments: null as readonly string[] | null,
		size: 0, // single row size
		iconSize: 0,
		darkMode: false,
		hidden: false,
		expand: false,
		shrink: false,
		nrows: 1,
		mode: XfcePanelPluginMode.Horizontal,
		small: false,
		screenPosition: XfceScreenPosition.None,
		locked: true,
		menuItems: [] as GObject[],
		flags: 0,
		menu: null as PanelPluginMenu | null,
		// menu block counter (configure insensitive)
		menuBlocked: 0,
		// autohide block counter
		panelLock: 0,
	};

	// gtk_style_context_add_class and gtk_widget_set_name results, applied by the view
	readonly styleClasses = new Set<string>();
	widgetName: string | undefined;

	// gtk_widget_get_toplevel (plugin) is a GtkWindow; the view sets this once
	// the plugin is packed into a panel window
	inToplevel = false;

	// view adapters for the GTK parts of the plugin
	menuFactory?: (menu: PanelPluginMenu) => PanelPluginMenuWidget;
	dialogConfirm?: (request: XfceDialogConfirmRequest) => Promise<boolean>;
	// gdk_window_get_root_origin and the monitor geometry of the plugin
	// window, undefined while the plugin has no GdkWindow
	windowGeometry?: () => { x: number; y: number; monitor: Rectangle } | undefined;
	// gtk_widget_get_settings: gtk-application-prefer-dark-theme
	gtkSettings?: { setProperty(name: string, value: unknown): void; resetProperty?(name: string): void };
	// the GDK calls of xfce_panel_plugin_popup_window
	popupHost?: PanelPluginPopupHost;

	private readonly sizeHandlers = new Map<number, { callback: SignalHandler; after: boolean }>();
	private readonly menuRegistrations = new Map<PanelPluginMenuWidget, number[]>();
	private readonly menuReposition = new Map<PanelPluginMenuWidget, ReturnType<typeof setTimeout>>();
	private idleMove?: ReturnType<typeof setTimeout>;
	// g_object_set_data (plugin, "window-reposition-window", "-widget", "-id")
	private windowReposition: { window: PanelPluginPopupWindow; widget: unknown; id: ReturnType<typeof setTimeout> | 0 } | null = null;
	// the handlers popup_window connects on each window (g_signal_handlers_disconnect_by_func
	// in popup_window_hide) and g_object_set_data (window, "seat-grabbed")
	private readonly popupWindows = new Map<PanelPluginPopupWindow, { handlers: number[]; ungrab: (() => void) | null }>();

	// klass->construct: object oriented plugins override this
	protected construct?(): void;
	// class closures of the RUN_LAST signals (XfcePanelPluginClass)
	protected onAbout?(): void;
	protected onConfigurePlugin?(): void;
	protected onFreeData?(): void;
	protected onHiddenEvent?(hidden: boolean): void;
	protected onOrientationChanged?(orientation: GtkOrientation): void;
	protected onModeChanged?(mode: XfcePanelPluginMode): void;
	protected onNrowsChanged?(rows: number): void;
	protected onRemoteEvent?(name: string, value: ProviderValue | null): boolean;
	protected onRemoved?(): void;
	protected onSave?(): void;
	protected onSizeChanged?(size: number): boolean;
	protected onScreenPositionChanged?(position: XfceScreenPosition): void;

	constructor(properties: XfcePanelPluginConstructProperties = {}) {
		super({});
		// xfce_panel_plugin_class_init: class closures of the signals
		const closures: [string, ((...args: never[]) => unknown) | undefined][] = [
			['about', this.onAbout], ['configure-plugin', this.onConfigurePlugin], ['free-data', this.onFreeData],
			['hidden-event', this.onHiddenEvent], ['orientation-changed', this.onOrientationChanged],
			['mode-changed', this.onModeChanged], ['nrows-changed', this.onNrowsChanged],
			['remote-event', this.onRemoteEvent], ['removed', this.onRemoved], ['save', this.onSave],
			['screen-position-changed', this.onScreenPositionChanged],
		];
		for (const [signal, closure] of closures) {
			if (closure) this.setDefaultHandler(signal, (_sender, ...args) => (closure as (...args: unknown[]) => unknown).apply(this, args));
		}

		// g_object_new passes the construct-only properties to set_property
		// before the constructor returns and the others after it
		const entries = Object.entries(properties).filter(([, value]) => value !== undefined);
		for (const [key, value] of entries) if (constructOnly.has(key)) this.setConstructProperty(key, value);

		// xfce_panel_plugin_constructor: all the properties are set and can be used in public
		this.priv.flags |= PluginFlags.Constructed;

		for (const [key, value] of entries) if (!constructOnly.has(key)) this.setProperty(key, value);
	}

	private hasFlag(flag: PluginFlags): boolean { return (this.priv.flags & flag) !== 0; }
	private get constructed(): boolean { return this.hasFlag(PluginFlags.Constructed); }
	// XFCE_PANEL_PLUGIN_CONSTRUCT_CALLED
	private get constructCalled(): boolean { return this.construct === undefined || this.hasFlag(PluginFlags.Realized); }

	private setConstructProperty(name: string, value: unknown): void {
		const priv = this.priv;
		switch (name) {
			case 'name':
			case 'unique-id':
				if (name === 'name') {
					priv.name = value == null ? null : String(value);
					this.styleClasses.add('panel-plugin');
					if (priv.name !== null) this.styleClasses.add(priv.name);
				} else priv.uniqueId = Number(value);
				// give the widget a unique name for theming
				if (priv.uniqueId !== -1 && priv.name !== null) this.widgetName = priv.name + '-' + priv.uniqueId;
				break;
			case 'display-name': priv.displayName = value == null ? null : String(value); break;
			case 'comment': priv.comment = value == null ? null : String(value); break;
			case 'arguments': priv.arguments = Array.isArray(value) ? [...value].map(String) : null; break;
		}
	}

	// xfce_panel_plugin_get_property
	override getProperty<T>(name: string): T {
		const priv = this.priv;
		switch (name) {
			case 'name': return priv.name as T;
			case 'display-name': return priv.displayName as T;
			case 'comment': return priv.comment as T;
			case 'unique-id': return priv.uniqueId as T;
			case 'arguments': return priv.arguments as T;
			case 'orientation': return this.getOrientation() as T;
			case 'size': return (priv.size * priv.nrows) as T;
			case 'icon-size': return priv.iconSize as T;
			case 'dark-mode': return priv.darkMode as T;
			case 'nrows': return priv.nrows as T;
			case 'mode': return priv.mode as T;
			case 'small': return priv.small as T;
			case 'screen-position': return priv.screenPosition as T;
			case 'expand': return priv.expand as T;
			case 'shrink': return priv.shrink as T;
		}
		return super.getProperty<T>(name);
	}

	// xfce_panel_plugin_set_property
	override setProperty(name: string, value: unknown): void {
		if (constructOnly.has(name) || readOnly.has(name)) {
			console.warn('XfcePanelPlugin: property "' + name + '" is not writable');
			return;
		}
		switch (name) {
			case 'dark-mode': this.setDarkMode(Boolean(value)); return;
			case 'small': this.setSmall(Boolean(value)); return;
			case 'expand': this.setExpand(Boolean(value)); return;
			case 'shrink': this.setShrink(Boolean(value)); return;
		}
		super.setProperty(name, value);
	}

	// size-changed uses g_signal_accumulator_true_handled, which the vgtk
	// GObject emission does not have: keep its handlers here
	override connect(name: string, callback: SignalHandler, options: { after?: boolean } = {}): number {
		if (name !== 'size-changed') return super.connect(name, callback, options);
		const id = super.connect('size-changed::accumulated', () => undefined, options);
		this.sizeHandlers.set(id, { callback, after: options.after === true });
		return id;
	}

	override disconnect(id: number): void {
		this.sizeHandlers.delete(id);
		super.disconnect(id);
	}

	private emitSizeChanged(size: number): boolean {
		const handlers = [...this.sizeHandlers.entries()];
		const run = (after: boolean): boolean | undefined => {
			for (const [id, handler] of handlers) {
				if (handler.after !== after || !this.sizeHandlers.has(id)) continue;
				if (handler.callback(this, size) === true) return true;
			}
			return undefined;
		};
		if (run(false)) return true;
		if (this.onSizeChanged && this.onSizeChanged(size) === true) return true;
		return run(true) === true;
	}

	// xfce_panel_plugin_dispose and xfce_panel_plugin_finalize
	override dispose(): void {
		if (!this.hasFlag(PluginFlags.Disposed)) {
			// allow the plugin to cleanup
			if (this.constructCalled) this.emit('free-data');

			// plugin disposed, don't try this again
			this.priv.flags |= PluginFlags.Disposed;
		}
		clearTimeout(this.idleMove);
		for (const id of this.menuReposition.values()) clearTimeout(id);
		this.menuReposition.clear();
		this.sizeHandlers.clear();
		super.dispose();

		this.priv.menuItems = [];
		this.priv.propertyBase = null;
	}

	// gtk_widget_destroy: "destroy" closes windows taken with take_window
	destroy(): void {
		this.emit('destroy');
		this.dispose();
	}

	// xfce_panel_plugin_realize
	realize(): void {
		// launch the construct function for object oriented plugins, but do this only once
		if (!this.hasFlag(PluginFlags.Realized)) {
			this.priv.flags |= PluginFlags.Realized;

			// whether this is an object plugin
			this.construct?.();
		}
	}

	// xfce_panel_plugin_button_press_event
	buttonPressEvent(event: PanelPluginButtonEvent): boolean {
		// get the default accelerator modifier mask
		const controlOnly = event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey;

		if (event.button === 3 || (event.button === 1 && controlOnly)) {
			// get the panel menu
			const menu = this.menuGet();

			// if the menu is block, some items are insensitive
			if (menu.properties) {
				menu.properties.sensitive = this.priv.menuBlocked === 0;
				menu.widget?.setItemSensitive?.(menu.properties.id, menu.properties.sensitive);
			}

			// gtk_layer_is_supported () is FALSE on Broadway: no layer-shell branch
			menu.widget?.popupAtPointer(event);
			return true;
		}
		return false;
	}

	// xfce_panel_plugin_idle_move
	private idleMoveCallback(): void {
		this.idleMove = undefined;
		// move the plugin
		xfcePanelPluginProviderEmitSignal(this, XfcePanelPluginProviderSignal.MovePlugin);
	}

	// xfce_panel_plugin_menu_move
	menuMove(): void {
		// wait for the popup to go down
		clearTimeout(this.idleMove);
		this.idleMove = setTimeout(() => this.idleMoveCallback(), 0);
	}

	// xfce_panel_plugin_menu_remove; xfce_dialog_confirm runs a nested main
	// loop in C, here the view answers asynchronously
	async menuRemove(): Promise<void> {
		this.blockAutohide(true);

		const label = 'Remove';
		const text = 'Removing the item from the panel also means its configuration will be lost.';

		// create question dialog (similar code is also in panel-preferences-dialog.c)
		const confirmed = this.dialogConfirm ? await this.dialogConfirm({
			stockId: 'list-remove', confirmLabel: label, secondaryText: text,
			primaryText: 'Are you sure that you want to remove "' + (this.getDisplayName() ?? '') + '"?',
		}) : false;
		if (confirmed) {
			// send signal to unlock the panel before removing the plugin
			this.blockAutohide(false);

			// ask the panel or wrapper to remove the plugin
			this.remove();
		} else this.blockAutohide(false);
	}

	// xfce_panel_plugin_menu_add_items
	menuAddItems(): void {
		// open items dialog
		if (!this.getLocked()) xfcePanelPluginProviderEmitSignal(this, XfcePanelPluginProviderSignal.AddNewItems);
	}

	// xfce_panel_plugin_menu_panel_preferences
	menuPanelPreferences(): void {
		// open preferences dialog
		if (!this.getLocked()) xfcePanelPluginProviderEmitSignal(this, XfcePanelPluginProviderSignal.PanelPreferences);
	}

	// xfce_panel_plugin_menu_panel_logout
	menuPanelLogout(): void {
		// logout the session
		xfcePanelPluginProviderEmitSignal(this, XfcePanelPluginProviderSignal.PanelLogout);
	}

	// xfce_panel_plugin_menu_panel_about
	menuPanelAbout(): void {
		// open the about dialog of the panel
		xfcePanelPluginProviderEmitSignal(this, XfcePanelPluginProviderSignal.PanelAbout);
	}

	// xfce_panel_plugin_menu_panel_help
	menuPanelHelp(): void {
		// open the manual of the panel
		xfcePanelPluginProviderEmitSignal(this, XfcePanelPluginProviderSignal.PanelHelp);
	}

	// xfce_panel_plugin_menu_get
	menuGet(): PanelPluginMenu {
		if (this.priv.menu === null) {
			const locked = this.getLocked();
			const entries: PanelPluginMenuEntry[] = [];
			const menu: PanelPluginMenu = { entries };
			const item = (id: string, label: string, icon: string | undefined, activate: () => void, visible = true): Extract<PanelPluginMenuEntry, { kind: 'item' }> =>
				({ kind: 'item', id, label, icon, visible, sensitive: true, activate });

			// item with plugin name
			entries.push({ kind: 'item', id: 'title', label: this.getDisplayName() ?? '', visible: true, sensitive: false });

			// add custom menu items
			for (const custom of this.priv.menuItems) entries.push({ kind: 'custom', item: custom });

			// separator
			entries.push({ kind: 'separator' });

			if (!locked) {
				// properties item
				menu.properties = item('properties', '_Properties', 'document-properties', () => this.showConfigure(), this.hasFlag(PluginFlags.ShowConfigure));
				entries.push(menu.properties);

				// about item
				menu.about = item('about', '_About', 'help-about', () => this.showAbout(), this.hasFlag(PluginFlags.ShowAbout));
				entries.push(menu.about);

				// move item
				entries.push(item('move', '_Move', 'go-next', () => this.menuMove()));

				// separator
				entries.push({ kind: 'separator' });

				// remove
				entries.push(item('remove', '_Remove', 'list-remove', () => void this.menuRemove()));

				// separator
				entries.push({ kind: 'separator' });
			}

			// create a panel submenu item
			const submenu: PanelPluginMenuEntry[] = [];
			entries.push({ kind: 'item', id: 'panel', label: 'Pane_l', visible: true, sensitive: true, submenu });

			if (!locked) {
				// add new items
				submenu.push(item('add-items', 'Add _New Items...', 'list-add', () => this.menuAddItems()));

				// customize panel
				submenu.push(item('preferences', 'Panel Pr_eferences...', 'preferences-system', () => this.menuPanelPreferences()));

				// separator
				submenu.push({ kind: 'separator' });
			}

			// logout item
			submenu.push(item('logout', 'Log _Out', 'system-log-out', () => this.menuPanelLogout()));

			// separator
			submenu.push({ kind: 'separator' });

			// help item
			submenu.push(item('help', '_Help', 'help-browser', () => this.menuPanelHelp()));

			// about item
			submenu.push(item('panel-about', 'About', 'help-about', () => this.menuPanelAbout()));

			// gtk_menu_new and gtk_menu_attach_to_widget
			menu.widget = this.menuFactory?.(menu);

			// set panel menu
			this.priv.menu = menu;
		}

		// block autohide when this menu is shown
		if (this.priv.menu.widget) this.registerMenu(this.priv.menu.widget);

		return this.priv.menu;
	}

	// xfce_panel_plugin_relative_filename
	private relativeFilename(): string | null {
		if (this.getName() === null || this.getUniqueId() === -1) return null;

		// return the relative configuration filename
		return panelPluginRcRelativePath(this.priv.name!, this.priv.uniqueId);
	}

	// xfce_panel_plugin_unregister_menu
	private unregisterMenu(menu: PanelPluginMenuWidget): void {
		// disconnect this signal
		for (const id of this.menuRegistrations.get(menu) ?? []) menu.disconnect(id);
		this.menuRegistrations.delete(menu);

		// remove pending source
		const id = this.menuReposition.get(menu);
		if (id !== undefined) {
			clearTimeout(id);
			this.menuReposition.delete(menu);
		}

		// tell panel it needs to unlock
		this.blockAutohide(false);
	}

	// xfce_panel_plugin_set_size
	setSize(size: number): void {
		if (!this.constructCalled) return;

		// check if update is required, -1 for forced property emit by xfce_panel_plugin_set_nrows
		if (this.priv.size !== size) {
			if (size !== -1) this.priv.size = size;

			const realSize = this.priv.size * this.priv.nrows;

			const handled = this.emitSizeChanged(realSize);

			// handle the size when not done by the plugin
			if (!handled) this.setSizeRequest(realSize, realSize);

			this.notify('size');
		}
	}

	// gtk_widget_set_size_request on the plugin widget
	setSizeRequest(width: number, height: number): void {
		super.setProperty('width-request', width);
		super.setProperty('height-request', height);
	}

	// xfce_panel_plugin_set_icon_size
	setIconSize(iconSize: number): void {
		if (this.priv.iconSize !== iconSize) {
			this.priv.iconSize = iconSize;
			this.notify('icon-size');

			// also update the size so the icon gets re-rendered
			this.setSize(-1);
		}
	}

	// xfce_panel_plugin_set_dark_mode
	setDarkMode(darkMode: boolean): void {
		if (this.priv.darkMode !== darkMode) {
			this.priv.darkMode = darkMode;
			this.notify('dark-mode');

			const settings = this.gtkSettings;
			if (!darkMode) settings?.resetProperty?.('gtk-application-prefer-dark-theme');
			settings?.setProperty('gtk-application-prefer-dark-theme', darkMode);
		}
	}

	// xfce_panel_plugin_hidden_event
	hiddenEvent(hidden: boolean): void {
		if (!this.constructCalled) return;

		// check if update is required
		if (this.priv.hidden !== hidden) {
			this.priv.hidden = hidden;
			this.emit('hidden-event', hidden);
		}
	}

	// xfce_panel_plugin_set_mode
	setMode(mode: XfcePanelPluginMode): void {
		if (!this.constructCalled) return;

		// check if update is required
		if (this.priv.mode !== mode) {
			const oldOrientation = this.getOrientation();

			this.priv.mode = mode;

			this.emit('mode-changed', mode);

			this.notify('mode');

			// emit old orientation property for compatibility
			const newOrientation = this.getOrientation();
			if (oldOrientation !== newOrientation) {
				this.emit('orientation-changed', newOrientation);
				this.notify('orientation');
			}
		}
	}

	// xfce_panel_plugin_set_nrows
	setNrows(rows: number): void {
		if (!this.constructCalled) return;

		const nrows = Math.max(rows, 1);

		// check if update is required
		if (this.priv.nrows !== nrows) {
			this.priv.nrows = nrows;

			this.emit('nrows-changed', nrows);

			this.notify('nrows');

			// also the size changed
			this.setSize(-1);
		}
	}

	// xfce_panel_plugin_set_screen_position
	setScreenPosition(screenPosition: XfceScreenPosition): void {
		if (!this.constructCalled) return;

		// check if update is required
		if (this.priv.screenPosition !== screenPosition || xfceScreenPositionIsFloating(screenPosition)) {
			this.priv.screenPosition = screenPosition;

			this.emit('screen-position-changed', screenPosition);

			this.notify('screen-position');
		}
	}

	// xfce_panel_plugin_save
	save(): void {
		if (!this.constructCalled) return;

		// only send the save signal if the plugin is not locked
		if (this.priv.menuBlocked === 0 && !this.getLocked()) this.emit('save');
	}

	// xfce_panel_plugin_get_show_configure
	getShowConfigure(): boolean {
		return this.hasFlag(PluginFlags.ShowConfigure);
	}

	// xfce_panel_plugin_show_configure
	showConfigure(): void {
		if (!this.constructCalled) return;

		if (this.priv.menuBlocked === 0 && !this.getLocked()) this.emit('configure-plugin');
	}

	// xfce_panel_plugin_get_show_about
	getShowAbout(): boolean {
		return this.hasFlag(PluginFlags.ShowAbout);
	}

	// xfce_panel_plugin_show_about
	showAbout(): void {
		if (!this.constructCalled) return;

		this.emit('about');
	}

	// xfce_panel_plugin_removed
	removed(): void {
		if (!this.getLocked()) this.emit('removed');
	}

	// xfce_panel_plugin_remote_event; the handle is unused by internal plugins
	remoteEvent(name: string, value: ProviderValue | null, _handle?: { value: number }): boolean {
		if (!this.constructCalled) return false;

		// no accumulator: the last handler's return value, FALSE without handlers
		return this.emit('remote-event', name, value) === true;
	}

	// xfce_panel_plugin_set_locked
	setLocked(locked: boolean): void {
		if (this.priv.locked !== locked) {
			this.priv.locked = locked;

			// destroy the menu if it exists
			if (this.priv.locked) this.menuDestroy();
		}
	}

	// xfce_panel_plugin_ask_remove
	askRemove(): void {
		void this.menuRemove();
	}

	isInToplevel(): boolean {
		return this.inToplevel;
	}

	// xfce_panel_plugin_get_name
	getName(): string | null {
		if (!this.constructed) return null;
		return this.priv.name;
	}

	// xfce_panel_plugin_get_display_name
	getDisplayName(): string | null {
		if (!this.constructed) return null;
		if (this.priv.displayName) return this.priv.displayName;
		return this.priv.name;
	}

	// xfce_panel_plugin_get_comment
	getComment(): string | null {
		if (!this.constructed) return null;
		return this.priv.comment;
	}

	// xfce_panel_plugin_get_unique_id
	getUniqueId(): number {
		if (!this.constructed) return -1;
		return this.priv.uniqueId;
	}

	// xfce_panel_plugin_get_property_base
	getPropertyBase(): string | null {
		if (!this.constructed) return null;

		// create the propert if needed
		if (this.priv.propertyBase === null) this.priv.propertyBase = pluginsPropertyBase(this.priv.uniqueId);

		return this.priv.propertyBase;
	}

	// xfce_panel_plugin_get_arguments
	getArguments(): readonly string[] | null {
		if (!this.constructed) return null;
		return this.priv.arguments;
	}

	// xfce_panel_plugin_get_size
	getSize(): number {
		if (!this.constructed) return -1;
		return panelPluginRealSize(this.priv.size, this.priv.nrows);
	}

	// xfce_panel_plugin_get_expand
	getExpand(): boolean {
		if (!this.constructed) return false;
		return this.priv.expand;
	}

	// xfce_panel_plugin_set_expand
	setExpand(expand: boolean): void {
		if (!this.constructed) return;

		// check if update is required
		if (this.priv.expand !== expand) {
			this.priv.expand = expand;

			// emit signal (in provider)
			xfcePanelPluginProviderEmitSignal(this, expand ? XfcePanelPluginProviderSignal.ExpandPlugin : XfcePanelPluginProviderSignal.CollapsePlugin);

			this.notify('expand');
		}
	}

	// xfce_panel_plugin_get_shrink
	getShrink(): boolean {
		if (!this.constructed) return false;
		return this.priv.shrink;
	}

	// xfce_panel_plugin_set_shrink
	setShrink(shrink: boolean): void {
		if (!this.constructed) return;

		// check if update is required
		if (this.priv.shrink !== shrink) {
			this.priv.shrink = shrink;

			// emit signal (in provider)
			xfcePanelPluginProviderEmitSignal(this, shrink ? XfcePanelPluginProviderSignal.ShrinkPlugin : XfcePanelPluginProviderSignal.UnshrinkPlugin);

			this.notify('shrink');
		}
	}

	// xfce_panel_plugin_get_small
	getSmall(): boolean {
		if (!this.constructed) return false;
		return this.priv.small;
	}

	// xfce_panel_plugin_set_small
	setSmall(small: boolean): void {
		if (!this.constructed) return;

		// check if update is required
		if (this.priv.small !== small) {
			this.priv.small = small;

			// emit signal (in provider)
			xfcePanelPluginProviderEmitSignal(this, small ? XfcePanelPluginProviderSignal.SmallPlugin : XfcePanelPluginProviderSignal.UnsmallPlugin);

			this.notify('small');
		}
	}

	// xfce_panel_plugin_get_icon_size
	getIconSize(): number {
		if (!this.constructed) return 0;
		return panelPluginIconSize(this.priv.size, this.priv.nrows, this.priv.iconSize);
	}

	// xfce_panel_plugin_get_orientation
	getOrientation(): GtkOrientation {
		return this.priv.mode === XfcePanelPluginMode.Horizontal ? 'horizontal' : 'vertical';
	}

	// xfce_panel_plugin_get_mode
	getMode(): XfcePanelPluginMode {
		if (!this.constructed) return XfcePanelPluginMode.Horizontal;
		return this.priv.mode;
	}

	// xfce_panel_plugin_get_nrows
	getNrows(): number {
		if (!this.constructed) return 1;
		return this.priv.nrows;
	}

	// xfce_panel_plugin_get_screen_position
	getScreenPosition(): XfceScreenPosition {
		if (!this.constructed) return XfceScreenPosition.None;
		return this.priv.screenPosition;
	}

	// xfce_panel_plugin_take_window; gtk_window_set_screen is moot with one GdkScreen
	takeWindow(window: { destroy(): void }): void {
		this.connect('destroy', () => window.destroy());
	}

	// xfce_panel_plugin_add_action_widget; the widget emits GDK-numbered
	// button events (the view converts DOM PointerEvent.button)
	addActionWidget(widget: GObject): void {
		widget.connect('button-press-event', (_widget, event: PanelPluginButtonEvent) => this.buttonPressEvent(event));
	}

	// xfce_panel_plugin_menu_insert_item
	menuInsertItem(item: GObject): void {
		// take the item and add to internal list
		this.priv.menuItems.push(item);
	}

	// xfce_panel_plugin_menu_show_configure
	menuShowConfigure(): void {
		if (!this.constructed) return;

		this.priv.flags |= PluginFlags.ShowConfigure;

		// show the menu item if the menu is already generated
		if (this.priv.menu !== null) {
			// get and show the properties item
			const menu = this.menuGet();
			if (menu.properties) {
				menu.properties.visible = true;
				menu.widget?.setItemVisible?.(menu.properties.id, true);
			}
		}

		// emit signal, used by the external plugin
		xfcePanelPluginProviderEmitSignal(this, XfcePanelPluginProviderSignal.ShowConfigure);
	}

	// xfce_panel_plugin_menu_show_about
	menuShowAbout(): void {
		if (!this.constructed) return;

		this.priv.flags |= PluginFlags.ShowAbout;

		// show the menu item if the menu is already generated
		if (this.priv.menu !== null) {
			// get and show the about item
			const menu = this.menuGet();
			if (menu.about) {
				menu.about.visible = true;
				menu.widget?.setItemVisible?.(menu.about.id, true);
			}
		}

		// emit signal, used by the external plugin
		xfcePanelPluginProviderEmitSignal(this, XfcePanelPluginProviderSignal.ShowAbout);
	}

	// xfce_panel_plugin_menu_destroy
	menuDestroy(): void {
		if (!this.constructed) return;

		this.priv.menuItems = [];

		// ignore the request for destruction if the menu is popped up
		const menu = this.priv.menu;
		if (menu !== null && !(menu.widget?.isVisible?.() ?? false)) {
			menu.widget?.detach?.();
			this.priv.menu = null;
		}
	}

	// the cached right-click menu (priv->menu), for the view adapter
	get menu(): PanelPluginMenu | null {
		return this.priv.menu;
	}

	// xfce_panel_plugin_get_locked
	getLocked(): boolean {
		return this.priv.locked;
	}

	// xfce_panel_plugin_remove
	remove(): void {
		// ask the panel or wrapper to remove the plugin
		xfcePanelPluginProviderEmitSignal(this, XfcePanelPluginProviderSignal.RemovePlugin);
	}

	// xfce_panel_plugin_block_menu
	blockMenu(): void {
		// increase block counter
		this.priv.menuBlocked++;
	}

	// xfce_panel_plugin_unblock_menu
	unblockMenu(): void {
		// decrease block counter
		if (this.priv.menuBlocked > 0) this.priv.menuBlocked--;
	}

	// xfce_panel_plugin_register_menu
	registerMenu(menu: PanelPluginMenuWidget): void {
		if (!this.constructed) return;

		// connect signal to menu to decrease counter
		const unregister = () => this.unregisterMenu(menu);
		const ids = this.menuRegistrations.get(menu) ?? [];
		for (const signal of ['deactivate', 'selection-done', 'destroy', 'hide']) ids.push(menu.connect(signal, unregister));
		this.menuRegistrations.set(menu, ids);

		// tell panel it needs to lock
		this.blockAutohide(true);
	}

	// xfce_panel_plugin_arrow_type
	arrowType(): GtkArrowType {
		if (!this.constructed) return GtkArrowType.None;

		// get the plugin screen position
		const screenPosition = this.getScreenPosition();

		// detect the arrow type
		if (xfceScreenPositionIsTop(screenPosition)) return GtkArrowType.Down;
		else if (xfceScreenPositionIsBottom(screenPosition)) return GtkArrowType.Up;
		else if (xfceScreenPositionIsLeft(screenPosition)) return GtkArrowType.Right;
		else if (xfceScreenPositionIsRight(screenPosition)) return GtkArrowType.Left;

		// floating
		const window = this.windowGeometry?.();
		if (window === undefined) return GtkArrowType.None;

		// get the monitor geometry and the plugin root origin
		const geometry = window.monitor;
		const { x, y } = window;

		// detect arrow type
		if (screenPosition === XfceScreenPosition.FloatingH) return y < geometry.y + Math.trunc(geometry.height / 2) ? GtkArrowType.Down : GtkArrowType.Up;
		return x < geometry.x + Math.trunc(geometry.width / 2) ? GtkArrowType.Right : GtkArrowType.Left;
	}

	// xfce_panel_plugin_position_widget. The X11 GtkPlug socket correction
	// is compiled out (ENABLE_X11) and layer-shell is unsupported on Broadway.
	positionWidget(request: PositionWidgetRequest): { x: number; y: number } {
		const { requisition, allocation: alloc, monitor: geometry } = request;

		// get the root position of the attach widget and add its allocation
		let x = request.toplevel.x + alloc.x;
		let y = request.toplevel.y + alloc.y;

		switch (this.arrowType()) {
			case GtkArrowType.Up: y -= requisition.height; break;
			case GtkArrowType.Down: y += alloc.height; break;
			case GtkArrowType.Left: x -= requisition.width; break;
			// GTK_ARROW_RIGHT and GTK_ARROW_NONE
			default: x += alloc.width; break;
		}

		// keep the menu inside the screen
		if (x > geometry.x + geometry.width - requisition.width) x = geometry.x + geometry.width - requisition.width;
		if (x < geometry.x) x = geometry.x;
		if (y > geometry.y + geometry.height - requisition.height) y = geometry.y + geometry.height - requisition.height;
		if (y < geometry.y) y = geometry.y;

		return { x, y };
	}

	// xfce_panel_plugin_position_menu (deprecated GtkMenuPositionFunc)
	positionMenu(menu: PanelPluginMenuWidget, request: PositionWidgetRequest): { x: number; y: number; pushIn: boolean } {
		// register the menu
		this.registerMenu(menu);

		// calculate the coordinates
		const { x, y } = this.positionWidget(request);

		// A workaround for Gtk3 popup menus with scroll buttons: menus are "pushed in" anyway
		return { x, y, pushIn: false };
	}

	// xfce_panel_plugin_popup_menu_reposition
	private popupMenuReposition(menu: PanelPluginMenuWidget): void {
		menu.reposition?.();
		this.menuReposition.delete(menu);
	}

	// xfce_panel_plugin_popup_menu
	popupMenu(menu: PanelPluginMenuWidget, widget?: unknown, triggerEvent?: PanelPluginButtonEvent): void {
		let widgetAnchor: MenuGravity = 'north-west', menuAnchor: MenuGravity = 'north-west';
		let popupAtWidget = true;

		// check if conditions are met to pop up menu at widget
		if (widget != null) {
			switch (this.arrowType()) {
				case GtkArrowType.Down: widgetAnchor = 'south-west'; menuAnchor = 'north-west'; break;
				case GtkArrowType.Right: widgetAnchor = 'north-east'; menuAnchor = 'north-west'; break;
				case GtkArrowType.Left: widgetAnchor = 'north-west'; menuAnchor = 'north-east'; break;
				case GtkArrowType.Up: widgetAnchor = 'north-west'; menuAnchor = 'south-west'; break;
				default: popupAtWidget = false; break;
			}
		} else popupAtWidget = false;

		// register the menu
		this.registerMenu(menu);

		// since we requested a panel lock, queue a menu repositioning in case the panel is hidden
		const id = this.menuReposition.get(menu);
		if (id !== undefined) clearTimeout(id);
		this.menuReposition.set(menu, setTimeout(() => this.popupMenuReposition(menu), 0));

		// pop up the menu
		if (popupAtWidget) menu.popupAtWidget(widget, widgetAnchor, menuAnchor, triggerEvent);
		else menu.popupAtPointer(triggerEvent);
	}

	// xfce_panel_plugin_popup_window_key_press_event
	private popupWindowKeyPressEvent(window: PanelPluginPopupWindow, event: PanelPluginPopupKeyEvent): boolean {
		if (event.key === 'Escape') {
			window.hide();
			return true;
		}

		return false;
	}

	// xfce_panel_plugin_popup_window_button_press_event
	private popupWindowButtonPressEvent(window: PanelPluginPopupWindow, event: unknown): boolean {
		const gdkwindow = this.popupHost?.windowAtPosition(event) ?? null;

		if (gdkwindow === null || gdkwindow !== window) {
			window.hide();
			return true;
		}

		return false;
	}

	// xfce_panel_plugin_popup_window_hide_idle and
	// xfce_panel_plugin_popup_window_has_toplevel_focus are only connected
	// when gtk_layer_is_supported (), which is FALSE on Broadway

	// xfce_panel_plugin_popup_window_hide
	private popupWindowHide(window: PanelPluginPopupWindow): void {
		const popup = this.popupWindows.get(window);
		if (popup) {
			for (const id of popup.handlers) window.disconnect(id);
			popup.handlers.length = 0;
		}

		const reposition = this.windowReposition;
		if (reposition !== null && reposition.id !== 0) {
			clearTimeout(reposition.id);
			reposition.id = 0;
		}

		this.blockAutohide(false);
		if (popup?.ungrab) {
			popup.ungrab();
			popup.ungrab = null;
		}
		this.popupWindows.delete(window);
	}

	// xfce_panel_plugin_popup_window_reposition
	private popupWindowReposition(): boolean {
		const reposition = this.windowReposition;
		if (reposition === null) return false;
		const { window, widget } = reposition;

		const request = this.popupHost?.measure(window, widget ?? null);
		if (request !== undefined) {
			const { x, y } = this.positionWidget(request);
			window.move(x, y);
		}

		reposition.id = 0;

		return false;
	}

	// xfce_panel_plugin_popup_window
	popupWindow(window: PanelPluginPopupWindow, widget: unknown = null): void {
		if (window.getProperty<boolean>('visible')) return;

		window.setProperty('type-hint', 'utility');
		window.setProperty('decorated', false);
		window.setProperty('resizable', false);
		window.setProperty('skip-taskbar-hint', true);
		window.setProperty('skip-pager-hint', true);
		window.setProperty('keep-above', true);
		// gtk_window_stick
		window.setProperty('sticky', true);

		// the GdkWindow the hints and the grab apply to
		this.popupHost?.realize(window);

		const handlers = [
			window.connect('hide', () => this.popupWindowHide(window)),
			window.connect('button-press-event', (_window, event: unknown) => this.popupWindowButtonPressEvent(window, event)),
			window.connect('key-press-event', (_window, event: PanelPluginPopupKeyEvent) => this.popupWindowKeyPressEvent(window, event)),
		];
		const popup = { handlers, ungrab: null as (() => void) | null };
		this.popupWindows.set(window, popup);

		// since we request a panel lock, queue a window repositioning in case the panel is hidden
		this.blockAutohide(true);
		this.windowReposition = { window, widget, id: 0 };
		this.popupWindowReposition();
		const reposition = this.windowReposition;
		reposition.id = setTimeout(() => this.popupWindowReposition(), 0);

		window.show();

		// this little hack is required at least on X11: G_USEC_PER_SEC / 10000 / 4
		// tries; the 10 ms g_usleep between them cannot block a browser thread
		for (let i = 0; i < 1000000 / 10000 / 4; i++) {
			popup.ungrab = this.popupHost?.seatGrab(window) ?? null;
			if (popup.ungrab !== null) break;
		}
	}

	// hides the popup windows still shown, as clock_plugin_free_data's
	// gtk_widget_destroy does before the plugin goes away, so their hide
	// handlers release the autohide lock while the provider signal still reaches the panel
	hidePopupWindows(): void {
		for (const window of [...this.popupWindows.keys()]) window.hide();
	}

	// xfce_panel_plugin_focus_widget
	focusWidget(widget: { grabFocus(): void }): void {
		if (!this.constructed) return;

		// focus the panel window
		xfcePanelPluginProviderEmitSignal(this, XfcePanelPluginProviderSignal.FocusPlugin);

		// let the widget grab focus
		widget.grabFocus();
	}

	// xfce_panel_plugin_block_autohide
	blockAutohide(blocked: boolean): void {
		if (!this.constructed) return;

		if (blocked) {
			// increase the counter
			this.priv.panelLock++;

			// tell panel it needs to lock
			if (this.priv.panelLock === 1) xfcePanelPluginProviderEmitSignal(this, XfcePanelPluginProviderSignal.LockPanel);
		} else {
			// decrease the counter
			if (this.priv.panelLock <= 0) return;
			this.priv.panelLock--;

			// tell panel it needs to unlock
			if (this.priv.panelLock === 0) xfcePanelPluginProviderEmitSignal(this, XfcePanelPluginProviderSignal.UnlockPanel);
		}
	}

	// xfce_panel_plugin_lookup_rc_file
	async lookupRcFile(services: ResourceServices): Promise<string | null> {
		if (!this.constructed) return null;

		const filename = this.relativeFilename();
		if (filename === null) return null;
		return xfceResourceLookup(services, XfceResourceType.Config, filename);
	}

	// xfce_panel_plugin_save_location
	async saveLocation(services: ResourceServices, create: boolean): Promise<string | null> {
		const filename = this.relativeFilename();
		if (filename === null) return null;
		return xfceResourceSaveLocation(services, XfceResourceType.Config, filename, create);
	}
}
