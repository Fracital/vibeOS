// xfce4-panel e801d6e2, plugins/directorymenu/directorymenu.c.
// Copyright (C) 2009-2010 Nick Schermer <nick@xfce.org>. GPL-2.0-or-later.
// The toggle button of directory_menu_plugin_init, the menus of
// directory_menu_plugin_menu, _menu_load (filled from the worker's items)
// and _menu_unload, and the dialog of directory_menu_plugin_create_new.
import { GtkToggleButton, GtkMenu, GtkImage, GtkImageMenuItem, GtkSeparator, GtkDialog, GtkGrid, GtkLabel, GtkEntry, type MenuAnchor } from '../../../../vgtk/index.ts';
import type { DirectoryItem, DirectoryState } from './directorymenu.ts';
import { panelUtilsSetAtkInfo } from '../../panel-utils.view.ts';

export const DIALOG_RESPONSE_CREATE = 0;
export const DIALOG_RESPONSE_OPEN = 1;

export class DirectoryMenuView extends GtkToggleButton {
	private menu?: GtkMenu;
	private pointer?: { clientX: number; clientY: number };
	// a remote popup at the pointer builds the menu without the button
	private atPointer = false;
	private readonly submenus = new Map<string, { menu: GtkMenu; item: GtkImageMenuItem }>();

	constructor(private readonly state: DirectoryState, _size: number, iconSize: number, private readonly widgetAnchor: MenuAnchor,
		private readonly menuAnchor: MenuAnchor, private readonly send: (event: string, value: string) => void, private readonly blockAutohide: (block: boolean) => void = () => {}) {
		super({ visible: true, relief: 'none', 'tooltip-text': state.tooltip, name: 'directorymenu-button' });
		this.addCssClass('panel-convenience-button');
		this.add(new GtkImage({ visible: true, src: state.icon, 'pixel-size': iconSize }));
		// directory_menu_plugin_set_property PROP_BASE_DIRECTORY
		panelUtilsSetAtkInfo(this, 'Directory Menu', state.tooltip);
		// directory_menu_plugin_menu runs on "toggled" when becoming active
		this.connect('toggled', () => {
			if (this.getActive()) this.send('directory-load', state.path);
			else this.menu?.popdown();
		});
	}

	// the widget half of directory_menu_plugin_remote_event
	remotePopup(pointer?: { clientX: number; clientY: number }): void {
		if (this.getActive() || this.menu?.getProperty<boolean>('visible')) return;
		if (pointer) {
			this.atPointer = true;
			this.pointer = pointer;
			this.send('directory-load', this.state.path);
			return;
		}
		this.setActive(true);
	}

	// directory_menu_plugin_menu_load for the root menu or a shown submenu
	updateMenu(path: string, items: DirectoryItem[]): void {
		const root = path === this.state.path && !this.submenus.has(path);
		if (root && !this.getActive() && !this.atPointer) return;
		const child = this.submenus.get(path);
		if (!root && !child?.menu.getProperty('visible')) return;
		const menu = root ? new GtkMenu() : child!.menu;
		if (root) {
			this.menu?.destroy();
			this.submenus.clear();
			this.menu = menu;
			const blocked = !this.atPointer;
			// directory_menu_plugin_deactivate
			menu.connect('deactivate', () => {
				this.setActive(false);
				if (blocked) this.blockAutohide(false);
				this.atPointer = false;
			});
		}
		for (const old of menu.getChildren()) old.destroy();
		for (const item of items) {
			if (item.kind === 'separator') {
				menu.append(new GtkSeparator({ visible: true }));
				continue;
			}
			const mi = new GtkImageMenuItem({ visible: true, label: item.label, src: item.icon, 'tooltip-text': item.tooltip || '' });
			if (item.kind === 'directory') {
				const sub = new GtkMenu();
				mi.setSubmenu(sub);
				this.submenus.set(item.path, { menu: sub, item: mi });
				sub.connect('show', () => this.send('directory-load', item.path));
				// directory_menu_plugin_menu_unload: defer child destruction until after
				// GtkMenuItem.activate() emits its 'activate' signal following deactivateChain().
				sub.connect('hide', () => {
					queueMicrotask(() => {
						if (!sub.getProperty('visible')) for (const old of sub.getChildren()) old.destroy();
					});
				});
			} else mi.connect('activate', () => this.send('directory-action', JSON.stringify([item.action, item.path])));
			menu.append(mi);
		}
		if (!root) {
			menu.popupAtWidget(child!.item, 'north-east', 'north-west');
			return;
		}
		if (this.atPointer && this.pointer) menu.popupAtPointer(this.pointer, this);
		else {
			this.blockAutohide(true);
			menu.popupAtWidget(this, this.widgetAnchor, this.menuAnchor);
		}
		this.pointer = undefined;
	}

	override destroy(): void {
		this.menu?.popdown();
		this.menu?.destroy();
		super.destroy();
	}
}

// directory_menu_plugin_create_new and _menu_name_entry_changed: Cancel,
// C_reate (0) and Create & _Open (1), with OPEN as the default response
export class DirectoryCreateView extends GtkDialog {
	constructor(folder: boolean, initial: string, respond: (name: string, open: boolean) => void) {
		super({ title: folder ? 'Create New Folder' : 'Create New Text Document', modal: true, visible: true });
		const grid = new GtkGrid({ visible: true, 'row-spacing': 9, 'column-spacing': 12, 'margin-start': 6, 'margin-end': 6, 'margin-top': 6, 'margin-bottom': 6 });
		grid.attach(new GtkImage({ visible: true, 'icon-name': folder ? 'folder' : 'text-x-generic', 'pixel-size': 48 }), 0, 0, 1, 2);
		grid.attach(new GtkLabel({ visible: true, label: 'Enter the new name:', xalign: 0 }), 1, 0, 1, 1);
		const entry = new GtkEntry({ visible: true, text: initial, hexpand: true });
		grid.attach(entry, 1, 1, 1, 1);
		this.getContentArea().add(grid);
		this.addButton('Cancel', -6);
		const create = this.addButton('Create', DIALOG_RESPONSE_CREATE);
		const open = this.addButton('Create & Open', DIALOG_RESPONSE_OPEN);
		this.setDefaultResponse(DIALOG_RESPONSE_OPEN);
		entry.connect('changed', () => {
			const sensitive = entry.getText().length > 0;
			create.setProperty('sensitive', sensitive);
			open.setProperty('sensitive', sensitive);
		});
		// gtk_entry_set_activates_default
		entry.connect('activate', () => { if (entry.getText().length > 0) this.response(DIALOG_RESPONSE_OPEN); });
		let answered = false;
		this.connect('response', (_, response: number) => {
			if (answered) return;
			answered = true;
			respond(response >= 0 ? entry.getText() : '', response === DIALOG_RESPONSE_OPEN);
		});
	}
}
