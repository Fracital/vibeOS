// xfce4-panel e801d6e2, libxfce4panel/xfce-panel-plugin.c (GTK parts).
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. Realizes the XfcePanelPlugin right-click menu with vgtk
// GtkMenu and turns DOM pointer input into the GdkEventButton the plugin
// reads. xfce_dialog_confirm is the panel's dialog host. Menu icons are icon names only: the
// worker does not resolve them to URLs yet, so they paint empty.
import { GtkImageMenuItem, GtkMenu, GtkMenuItem, GtkSeparator, GtkWidget, GtkWindow } from '../../../vgtk/index.ts';
import type { MenuAnchor } from '../../../vgtk/index.ts';
import {
	XfcePanelPlugin, type MenuGravity, type PanelPluginButtonEvent, type PanelPluginMenu,
	type PanelPluginMenuEntry, type PanelPluginMenuWidget, type PanelPluginPopupHost,
	type PanelPluginPopupWindow, type Rectangle, type XfceDialogConfirmRequest,
} from './xfce-panel-plugin.ts';
import { PROVIDER_SIGNAL, dispatchProviderSignal, type PanelProviderCallbacks, type XfcePanelPluginProviderSignal } from './provider.ts';
import type { XfcePanelPluginMode, XfceScreenPosition } from './libxfce4panel-enums.ts';

// GdkEventButton from a DOM mouse event: DOM buttons count from 0
export function gdkButtonEvent(event: MouseEvent): PanelPluginButtonEvent {
	return {
		button: event.button + 1, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey,
		altKey: event.altKey, metaKey: event.metaKey, clientX: event.clientX, clientY: event.clientY,
	};
}

// The plugin menu as a vgtk GtkMenu (gtk_menu_new, attach_to_widget).
export class PanelPluginGtkMenu extends GtkMenu implements PanelPluginMenuWidget {
	private readonly pluginItems = new Map<string, GtkMenuItem>();
	private readonly custom: GtkWidget[] = [];
	private lastPointer?: { clientX: number; clientY: number };

	constructor(menu: PanelPluginMenu, themeScope?: string) {
		super(themeScope ? { 'theme-scope': themeScope } : {});
		this.build(this, menu.entries);
	}

	private build(target: GtkMenu, entries: PanelPluginMenuEntry[]): void {
		for (const entry of entries) {
			if (entry.kind === 'separator') {
				target.append(new GtkSeparator({ visible: true }));
				continue;
			}
			if (entry.kind === 'custom') {
				const widget = entry.item;
				if (widget instanceof GtkWidget) {
					target.append(widget);
					this.custom.push(widget);
				}
				continue;
			}
			// the title item is gtk_menu_item_new_with_label, the others use mnemonics
			const label = entry.label, mnemonic = entry.id !== 'title';
			// panel_image_menu_item_new_with_mnemonic for items with an icon,
			// gtk_menu_item_new_with_label for the title and Panel submenu
			const item = entry.icon
				? new GtkImageMenuItem({ label, 'use-underline': mnemonic, 'icon-name': entry.icon, visible: entry.visible, 'no-show-all': !entry.visible, sensitive: entry.sensitive })
				: new GtkMenuItem({ label, 'use-underline': mnemonic, visible: entry.visible, sensitive: entry.sensitive });
			if (entry.activate) {
				const activate = entry.activate;
				item.connect('activate', () => activate());
			}
			if (entry.submenu) {
				const submenu = new GtkMenu({ 'theme-scope': this.getProperty('theme-scope') });
				this.build(submenu, entry.submenu);
				item.setSubmenu(submenu);
			}
			target.append(item);
			this.pluginItems.set(entry.id, item);
		}
	}

	setItemVisible(id: string, visible: boolean): void {
		const item = this.pluginItems.get(id);
		if (!item) return;
		item.setProperty('no-show-all', !visible);
		item.setVisible(visible);
	}

	setItemSensitive(id: string, sensitive: boolean): void {
		this.pluginItems.get(id)?.setSensitive(sensitive);
	}

	isVisible(): boolean {
		return this.getProperty<boolean>('visible') === true;
	}

	// gtk_menu_popup_at_pointer; without an event the last pointer position is used
	override popupAtPointer(event?: { clientX?: number; clientY?: number; target?: EventTarget | null }): void {
		if (event && event.clientX !== undefined && event.clientY !== undefined) this.lastPointer = { clientX: event.clientX, clientY: event.clientY };
		super.popupAtPointer(this.lastPointer ?? { clientX: 0, clientY: 0 });
	}

	// gtk_menu_popup_at_widget
	// trigger is a DOM event only when vgtk itself pops the menu up; the
	// plugin API passes its own button event, which carries no keyboard mode
	override popupAtWidget(widget: unknown, widgetAnchor?: MenuGravity | MenuAnchor, menuAnchor?: MenuGravity | MenuAnchor, trigger?: PanelPluginButtonEvent | Event): void {
		const domEvent = typeof Event !== 'undefined' && trigger instanceof Event ? trigger : undefined;
		if (widget instanceof GtkWidget) super.popupAtWidget(widget, widgetAnchor, menuAnchor, domEvent);
		else this.popupAtPointer(undefined);
	}

	// gtk_menu_detach: the inserted items belong to the plugin, not the menu
	detach(): void {
		for (const widget of this.custom) if (widget.parent) (widget.parent as GtkMenu).remove(widget);
		this.custom.length = 0;
		this.popdown();
		this.destroy();
	}
}

// What the panel window gives xfce_panel_plugin_popup_window.
export interface PanelPluginPopupOptions {
	// display.mountPopup on the panel's monitor: popup roots sit above the
	// WM windows without a frame, as a keep-above undecorated utility window
	mount(id: string, element: HTMLElement): () => void;
	// gtk_widget_get_toplevel (plugin): the panel window
	toplevel(): HTMLElement | undefined;
	// gdk_monitor_get_geometry of the panel window's monitor
	monitor(): Rectangle | undefined;
	// the other windows of the panel process: the seat grab has owner_events
	// TRUE, so a press on one of them reaches it instead of the popup
	ownerEvents?(target: Node): boolean;
}

// events a seat grab takes after the press it gave the popup window: the
// release, the click and the context menu of the same press
const grabbedFollowUps = ['pointerup', 'mouseup', 'click', 'auxclick', 'contextmenu'];

// The GDK calls of xfce_panel_plugin_popup_window over vgtk GtkWindow.
// gdk_seat_grab becomes capture listeners on the document: presses and keys
// outside the popup and outside the panel's own windows are emitted on the
// popup window, which is what a grab with owner_events TRUE delivers.
export function panelPluginPopupHost(pluginWidget: GtkWidget, id: string, options: PanelPluginPopupOptions): PanelPluginPopupHost {
	const realized = new Set<GtkWindow>();
	let serial = 0;
	const windowOf = (target: EventTarget | null): GtkWindow | undefined => {
		if (!(target instanceof Node)) return undefined;
		for (const window of realized) if (window.element.contains(target)) return window;
		return undefined;
	};
	return {
		realize(window: PanelPluginPopupWindow): void {
			if (!(window instanceof GtkWindow) || realized.has(window)) return;
			realized.add(window);
			const unmount = options.mount(id + '-' + serial++, window.element);
			window.element.style.position = 'fixed';
			// gtk_window_move of an unframed toplevel: the root origin is the
			// popup root's coordinate space
			window.connect('move-request', (_window, x: number, y: number) => {
				window.element.style.left = x + 'px';
				window.element.style.top = y + 'px';
			});
			window.connect('destroy', () => {
				realized.delete(window);
				unmount();
			});
		},
		measure(window: PanelPluginPopupWindow, widget: unknown) {
			if (!(window instanceof GtkWindow)) return undefined;
			const toplevel = options.toplevel(), monitor = options.monitor();
			if (!toplevel || !monitor) return undefined;
			// if the attach widget is null, use the panel plugin
			const attach = widget instanceof GtkWidget ? widget : pluginWidget;
			const top = toplevel.getBoundingClientRect(), rect = attach.element.getBoundingClientRect();
			// gtk_widget_get_preferred_size; a mapped window has its natural size allocated
			const box = window.element.getBoundingClientRect();
			const requisition = box.width > 0 || box.height > 0
				? { width: box.width, height: box.height }
				: { width: window.getPreferredWidth().natural, height: window.getPreferredHeight().natural };
			return {
				requisition,
				toplevel: { x: top.left, y: top.top },
				allocation: { x: rect.left - top.left, y: rect.top - top.top, width: rect.width, height: rect.height },
				monitor: { x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height },
			};
		},
		seatGrab(window: PanelPluginPopupWindow): (() => void) | null {
			if (!(window instanceof GtkWindow)) return null;
			const doc = window.element.ownerDocument;
			const abort = new AbortController();
			const delivered = (target: EventTarget | null) => target instanceof Node
				&& (window.element.contains(target) || options.ownerEvents?.(target) === true);
			const swallowFollowUps = () => {
				const swallow = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
				for (const type of grabbedFollowUps) doc.addEventListener(type, swallow, true);
				const release = () => setTimeout(() => { for (const type of grabbedFollowUps) doc.removeEventListener(type, swallow, true); }, 0);
				doc.addEventListener('pointerup', release, { capture: true, once: true });
			};
			doc.addEventListener('pointerdown', event => {
				if (delivered(event.target)) return;
				if (window.emit('button-press-event', event) !== true) return;
				event.preventDefault();
				event.stopPropagation();
				swallowFollowUps();
			}, { capture: true, signal: abort.signal });
			doc.addEventListener('keydown', event => {
				if (delivered(event.target)) return;
				if (window.emit('key-press-event', event) !== true) return;
				event.preventDefault();
				event.stopPropagation();
			}, { capture: true, signal: abort.signal });
			// the grabbed keyboard sends the keys to the popup
			window.element.focus({ preventScroll: true });
			return () => abort.abort();
		},
		windowAtPosition(event: unknown): unknown {
			const target = event instanceof Event ? event.target : null;
			const window = windowOf(target);
			if (window) return window;
			// a press on another window of the process (owner events) has that
			// window under the pointer; anything else is outside every window
			if (target instanceof Node && options.ownerEvents?.(target) === true) return options.toplevel() ?? null;
			return null;
		},
	};
}

export interface PanelPluginAttachOptions {
	name: string;
	uniqueId: number;
	displayName: string;
	comment?: string;
	arguments?: readonly string[];
	// the plugin widget in the itembar (the GtkEventBox of the plugin)
	widget: GtkWidget;
	themeScope?: string;
	// plugin constructors that call xfce_panel_plugin_menu_show_configure
	showConfigure: boolean;
	// panel_window_get_locked (xfconf_channel_is_property_locked)
	locked: boolean;
	mode: XfcePanelPluginMode;
	size: number;
	nrows: number;
	iconSize: number;
	screenPosition: XfceScreenPosition;
	// tasklist and systray buttons take plain right clicks themselves and
	// forward only Control clicks: false keeps the event from the plugin
	accept?: (event: MouseEvent) => boolean;
	// xfce_panel_plugin_menu_insert_item, in order
	menuItems?: readonly GtkMenuItem[];
	// xfce_dialog_confirm, true for GTK_RESPONSE_YES
	confirm: (request: XfceDialogConfirmRequest) => Promise<boolean>;
	callbacks: PanelProviderCallbacks;
	configure: (plugin: XfcePanelPlugin) => void;
	// the panel window parts xfce_panel_plugin_popup_window and the floating
	// case of xfce_panel_plugin_arrow_type read
	popup?: PanelPluginPopupOptions;
}

// Builds the XfcePanelPlugin of an internal plugin the way
// panel_module_new_plugin and panel_application_plugin_insert do for the
// parts the view owns: construct properties, provider-signal handler,
// panel_window_set_provider_info (locking, size, mode, position) and the
// button-press handler of the plugin widget.
export function attachPanelPlugin(options: PanelPluginAttachOptions): { plugin: XfcePanelPlugin; dispose(): void } {
	const plugin = new XfcePanelPlugin({
		name: options.name, 'unique-id': options.uniqueId, 'display-name': options.displayName,
		comment: options.comment ?? null, arguments: options.arguments ?? null,
	});
	for (const name of plugin.styleClasses) options.widget.addCssClass(name);
	if (plugin.widgetName && !options.widget.getProperty('name')) options.widget.setProperty('name', plugin.widgetName);

	plugin.menuFactory = menu => new PanelPluginGtkMenu(menu, options.themeScope);
	plugin.dialogConfirm = options.confirm;
	const popup = options.popup;
	if (popup) {
		plugin.popupHost = panelPluginPopupHost(options.widget, 'plugin-popup-' + options.uniqueId, popup);
		// gdk_window_get_root_origin of the plugin's GdkWindow (the panel
		// window's) and the geometry of its monitor
		plugin.windowGeometry = () => {
			const toplevel = popup.toplevel(), monitor = popup.monitor();
			if (!toplevel || !monitor) return undefined;
			const rect = toplevel.getBoundingClientRect();
			return { x: rect.left, y: rect.top, monitor: { x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height } };
		};
	}
	for (const item of options.menuItems ?? []) plugin.menuInsertItem(item);
	plugin.connect(PROVIDER_SIGNAL, (_sender, signal: XfcePanelPluginProviderSignal) => {
		dispatchProviderSignal(plugin, signal, options.callbacks);
	});
	plugin.connect('configure-plugin', () => options.configure(plugin));
	plugin.inToplevel = true;

	plugin.setLocked(options.locked);
	plugin.setNrows(options.nrows);
	plugin.setMode(options.mode);
	plugin.setScreenPosition(options.screenPosition);
	plugin.setIconSize(options.iconSize);
	plugin.setSize(options.size);
	plugin.realize();
	if (options.showConfigure) plugin.menuShowConfigure();

	const element = options.widget.element;
	const abort = new AbortController();
	let pressed = false;
	element.addEventListener('pointerdown', event => {
		// button 1 with only Control held opens the menu; GTK stops the press
		// there, so the click that follows must not reach the plugin buttons
		if (event.button !== 0 || !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
		if (!plugin.buttonPressEvent(gdkButtonEvent(event))) return;
		event.preventDefault();
		event.stopPropagation();
		pressed = true;
		element.addEventListener('click', click => {
			click.preventDefault();
			click.stopPropagation();
		}, { capture: true, once: true, signal: abort.signal });
	}, { capture: true, signal: abort.signal });
	element.addEventListener('contextmenu', event => {
		// on macOS Control+click fires contextmenu after the pointerdown above
		if (pressed) {
			pressed = false;
			event.preventDefault();
			return;
		}
		if (options.accept && !options.accept(event)) return;
		const gdk = gdkButtonEvent(event);
		gdk.button = 3;
		if (plugin.buttonPressEvent(gdk)) {
			event.preventDefault();
			event.stopPropagation();
		}
	}, { signal: abort.signal });

	return {
		plugin,
		dispose() {
			abort.abort();
			// a re-render can come while the menu is up: pop it down first
			// so its deactivate handler releases the autohide lock
			const menu = plugin.menu?.widget;
			if (menu instanceof GtkMenu) menu.popdown();
			// and the popup windows, whose hide handler releases theirs
			plugin.hidePopupWindows();
			plugin.inToplevel = false;
			plugin.setLocked(true);
			plugin.destroy();
		},
	};
}
