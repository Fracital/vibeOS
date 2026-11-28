// xfce4-panel e801d6e2, libxfce4panel/xfce-panel-plugin.c (GTK parts).
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. Realizes the XfcePanelPlugin right-click menu with vgtk
// GtkMenu and turns DOM pointer input into the GdkEventButton the plugin
// reads. xfce_dialog_confirm is the panel's dialog host. Menu icons are icon names only: the
// worker does not resolve them to URLs yet, so they paint empty.
import { GtkImageMenuItem, GtkMenu, GtkMenuItem, GtkSeparator, GtkWidget } from '../../../vgtk/index.ts';
import type { MenuAnchor } from '../../../vgtk/index.ts';
import {
	XfcePanelPlugin, type MenuGravity, type PanelPluginButtonEvent, type PanelPluginMenu,
	type PanelPluginMenuEntry, type PanelPluginMenuWidget, type XfceDialogConfirmRequest,
} from './xfce-panel-plugin.ts';
import { PROVIDER_SIGNAL, dispatchProviderSignal, type PanelProviderCallbacks, type XfcePanelPluginProviderSignal } from './provider.ts';
import type { XfcePanelPluginMode, XfceScreenPosition } from './libxfce4panel-enums.ts';

// gtk_label_new_with_mnemonic text without the underline markers; vgtk
// menu items have no mnemonic underline or Alt activation
export function mnemonicText(label: string): string {
	return label.replace(/_(_?)/g, (_match, escaped: string) => escaped);
}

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
			const label = entry.id === 'title' ? entry.label : mnemonicText(entry.label);
			// panel_image_menu_item_new_with_mnemonic for items with an icon,
			// gtk_menu_item_new_with_label for the title and Panel submenu
			const item = entry.icon
				? new GtkImageMenuItem({ label, 'icon-name': entry.icon, visible: entry.visible, 'no-show-all': !entry.visible, sensitive: entry.sensitive })
				: new GtkMenuItem({ label, visible: entry.visible, sensitive: entry.sensitive });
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
	override popupAtWidget(widget: unknown, widgetAnchor?: MenuGravity | MenuAnchor, menuAnchor?: MenuGravity | MenuAnchor, _event?: PanelPluginButtonEvent): void {
		if (widget instanceof GtkWidget) super.popupAtWidget(widget, widgetAnchor, menuAnchor);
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
			plugin.inToplevel = false;
			plugin.setLocked(true);
			plugin.destroy();
		},
	};
}
