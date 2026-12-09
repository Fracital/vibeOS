// libxfce4windowing 4.20.7, libxfce4windowingui/xfw-window-action-menu.c.
// Copyright (c) 2022 Brian Tarricone <brian@tarricone.org>. LGPL-2.1-or-later.
// XfwWindowActionMenu as a vgtk GtkMenu. xfw_window_action_menu_constructed
// builds the items in upstream order and update_menu_items sets them from the
// worker's XfwWindowActionMenuData. An activated item hands its
// XfwWindowAction to the caller, which runs xfwWindowActionMenuActivate on
// the worker's window. The images are the worker's update_menu_item_image
// lookups (xfwWindowActionMenuIcons).
import { GtkCheckMenuItem, GtkImageMenuItem, GtkMenu, GtkMenuItem, GtkRadioMenuItem, GtkSeparator, type WidgetProperties } from '../../../vgtk/index.ts';
import {
	XfwDirection, stripMnemonic, xfwWindowActionMenuMoveSubmenu, xfwWindowActionMenuUpdate,
	type XfwActionMenuIcons, type XfwWindowAction, type XfwWindowActionMenuData,
} from './xfw-window-action-menu.ts';

export class XfwWindowActionMenu extends GtkMenu {
	private window: XfwWindowActionMenuData;
	private readonly minItem: GtkImageMenuItem;
	private readonly maxItem: GtkImageMenuItem;
	private readonly fullscreenItem: GtkMenuItem;
	private readonly moveItem: GtkMenuItem;
	private readonly resizeItem: GtkMenuItem;
	private readonly aboveItem: GtkCheckMenuItem;
	private readonly pinItem: GtkRadioMenuItem;
	private readonly unpinItem: GtkRadioMenuItem;
	private readonly moveLeftItem: GtkMenuItem;
	private readonly moveRightItem: GtkMenuItem;
	private readonly moveUpItem: GtkMenuItem;
	private readonly moveDownItem: GtkMenuItem;
	private readonly moveWsItem: GtkMenuItem;
	private readonly moveWsSubmenu: GtkMenu;
	private readonly closeItem: GtkImageMenuItem;
	// g_signal_handlers_block_by_func of toggle_above_state and toggle_pinned_state
	private blocked = false;

	// xfw_window_action_menu_new and xfw_window_action_menu_constructed
	constructor(window: XfwWindowActionMenuData, icons: XfwActionMenuIcons, private readonly activateAction: (action: XfwWindowAction) => void, properties: WidgetProperties = {}) {
		super(properties);
		this.window = window;
		const connect = (item: GtkMenuItem, action: XfwWindowAction, blockable = false) => {
			item.connect('activate', () => { if (!(blockable && this.blocked)) this.activateAction(action); });
			this.append(item);
			return item;
		};

		this.minItem = connect(this.createImageMenuItem('', icons.minimize, icons.symbolic?.minimize), { action: 'minimize' }) as GtkImageMenuItem;
		this.maxItem = connect(this.createImageMenuItem('', icons.maximize, icons.symbolic?.maximize), { action: 'maximize' }) as GtkImageMenuItem;
		this.fullscreenItem = connect(new GtkMenuItem({ visible: true, label: '' }), { action: 'fullscreen' });
		this.moveItem = connect(new GtkMenuItem({ visible: true, label: stripMnemonic('_Move') }), { action: 'move' });
		this.resizeItem = connect(new GtkMenuItem({ visible: true, label: stripMnemonic('_Resize') }), { action: 'resize' });
		this.append(new GtkSeparator({ visible: true }));
		this.aboveItem = connect(new GtkCheckMenuItem({ visible: true, label: stripMnemonic('Always on _Top') }), { action: 'above' }, true) as GtkCheckMenuItem;
		this.pinItem = connect(new GtkRadioMenuItem({ visible: true, label: stripMnemonic('_Always on Visible Workspace') }), { action: 'pin' }, true) as GtkRadioMenuItem;
		this.unpinItem = connect(new GtkRadioMenuItem({ visible: true, label: stripMnemonic('_Only on This Workspace'), group: this.pinItem }), { action: 'pin' }, true) as GtkRadioMenuItem;
		this.moveLeftItem = connect(new GtkMenuItem({ visible: true, label: stripMnemonic('Move to Workspace _Left') }), { action: 'workspace', direction: XfwDirection.Left });
		this.moveRightItem = connect(new GtkMenuItem({ visible: true, label: stripMnemonic('Move to Workspace R_ight') }), { action: 'workspace', direction: XfwDirection.Right });
		this.moveUpItem = connect(new GtkMenuItem({ visible: true, label: stripMnemonic('Move to Workspace _Up') }), { action: 'workspace', direction: XfwDirection.Up });
		this.moveDownItem = connect(new GtkMenuItem({ visible: true, label: stripMnemonic('Move to Workspace _Down') }), { action: 'workspace', direction: XfwDirection.Down });
		this.moveWsItem = new GtkMenuItem({ visible: true, label: stripMnemonic('Move to Another _Workspace') });
		this.append(this.moveWsItem);
		this.moveWsSubmenu = new GtkMenu(properties);
		this.moveWsItem.setSubmenu(this.moveWsSubmenu);
		this.append(new GtkSeparator({ visible: true }));
		this.closeItem = connect(this.createImageMenuItem(stripMnemonic('_Close'), icons.close, icons.symbolic?.close), { action: 'close' }) as GtkImageMenuItem;

		// gtk_widget_show_all and gtk_widget_hide: the items are built shown,
		// the menu itself stays hidden until it pops up
		this.updateMenuItems();
	}

	// create_image_menu_item: gtk_image_menu_item_new_with_mnemonic and
	// update_menu_item_image at GTK_ICON_SIZE_MENU
	private createImageMenuItem(label: string, icon: string, symbolic?: boolean): GtkImageMenuItem {
		return new GtkImageMenuItem({ visible: true, label, src: icon, 'pixel-size': 16, ...(symbolic !== undefined ? { symbolic } : {}) });
	}

	// window_state_changed, window_capabilities_changed and
	// window_workspace_changed run update_menu_items; the workspace manager's
	// workspace-created and workspace-destroyed run update_move_submenu
	setWindow(window: XfwWindowActionMenuData): void {
		const workspacesOnly = window.state === this.window.state && window.capabilities === this.window.capabilities
			&& window.workspace === this.window.workspace && window.neighbors.every((n, i) => n === this.window.neighbors[i]);
		this.window = window;
		if (workspacesOnly) this.updateMoveSubmenu();
		else this.updateMenuItems();
	}

	// set_item_mnemonic
	private setItemMnemonic(item: GtkMenuItem, text: string): void {
		item.setLabel(stripMnemonic(text));
	}

	private static showIf(item: GtkMenuItem, visible: boolean): void {
		item.setProperty('no-show-all', !visible);
		item.setVisible(visible);
	}

	// update_move_submenu
	private updateMoveSubmenu(): void {
		const submenu = this.moveWsSubmenu;
		for (const child of submenu.getChildren()) {
			submenu.remove(child);
			child.destroy();
		}

		const items = xfwWindowActionMenuMoveSubmenu(this.window);
		if (items !== null) {
			for (const entry of items) {
				const item = new GtkMenuItem({ visible: true, label: stripMnemonic(entry.label) });
				if (!entry.sensitive) item.setSensitive(false);
				item.connect('activate', () => this.activateAction({ action: 'workspace', workspace: entry.workspace }));
				submenu.append(item);
			}
			XfwWindowActionMenu.showIf(this.moveWsItem, true);
		} else XfwWindowActionMenu.showIf(this.moveWsItem, false);
	}

	// update_menu_items
	private updateMenuItems(): void {
		const states = xfwWindowActionMenuUpdate(this.window);

		this.setItemMnemonic(this.minItem, states.min.label);
		this.minItem.setSensitive(states.min.sensitive);

		this.setItemMnemonic(this.maxItem, states.max.label);
		this.maxItem.setSensitive(states.max.sensitive);

		this.setItemMnemonic(this.fullscreenItem, states.fullscreen.label);
		this.fullscreenItem.setSensitive(states.fullscreen.sensitive);

		this.moveItem.setSensitive(states.move.sensitive);
		this.resizeItem.setSensitive(states.resize.sensitive);

		this.blocked = true;
		try {
			this.aboveItem.setActive(states.above.active);
			this.aboveItem.setSensitive(states.above.sensitive);
			if (states.pinned) this.pinItem.setActive(true);
			else this.unpinItem.setActive(true);
			this.pinItem.setSensitive(states.pin.sensitive);
			this.unpinItem.setSensitive(states.unpin.sensitive);
		} finally {
			this.blocked = false;
		}

		XfwWindowActionMenu.showIf(this.moveLeftItem, states.moveLeft);
		XfwWindowActionMenu.showIf(this.moveRightItem, states.moveRight);
		XfwWindowActionMenu.showIf(this.moveUpItem, states.moveUp);
		XfwWindowActionMenu.showIf(this.moveDownItem, states.moveDown);

		this.updateMoveSubmenu();
	}

	// xfw_window_action_menu_dispose drops the window; the submenu goes with the item
	override destroy(): void {
		this.moveWsSubmenu.popdown();
		super.destroy();
	}
}
