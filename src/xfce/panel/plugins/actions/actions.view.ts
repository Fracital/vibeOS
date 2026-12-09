// xfce4-panel e801d6e2, plugins/actions/actions.c and actions-dialog.glade.
// Copyright (C) 2009-2011 Nick Schermer <nick@xfce.org>. GPL-2.0-or-later.
// Widget halves of actions_plugin_pack_idle, _action_button,
// _action_menu_item, _menu, _size_changed and _action_confirmation, plus the
// items tree of the configure dialog.
import {
	GtkBox, GtkGrid, GtkButton, GtkToggleButton, GtkLabel, GtkImage, GtkMenu, GtkImageMenuItem, GtkSeparator, GtkDialog,
	GtkListStore, GtkTreeView, GtkTreeViewColumn, GtkScrolledWindow, type MenuAnchor, type GtkWidget,
} from '../../../../vgtk/index.ts';
import type { ActionsState, ActionConfirmation } from './actions.ts';
import { ActionType, AppearanceType, actionsConfigureRows, actionsConfigureVisibleToggled, mnemonicText, type ActionsStoreRow } from './actions-entries.ts';

export class ActionsView extends GtkBox {
	private menu?: GtkMenu;
	private content?: GtkWidget;
	private readonly mode: number;
	private readonly size: number;
	private readonly nrows: number;
	private readonly iconSize: number;
	private readonly widgetAnchor: MenuAnchor;
	private readonly menuAnchor: MenuAnchor;
	private readonly activate: (name: string) => void;
	private readonly blockAutohide: (block: boolean) => void;

	constructor(state: ActionsState, mode: number, size: number, nrows: number, iconSize: number,
		widgetAnchor: MenuAnchor, menuAnchor: MenuAnchor, activate: (name: string) => void, blockAutohide: (block: boolean) => void = () => {}) {
		super({ visible: true, orientation: mode === 0 ? 'horizontal' : 'vertical' });
		this.mode = mode;
		this.size = size;
		this.nrows = nrows;
		this.iconSize = iconSize;
		this.widgetAnchor = widgetAnchor;
		this.menuAnchor = menuAnchor;
		this.activate = activate;
		this.blockAutohide = blockAutohide;
		this.update(state);
	}

	update(state: ActionsState): void {
		this.menu?.popdown();
		this.menu?.destroy();
		this.menu = undefined;
		this.content?.destroy();
		this.content = undefined;
		const { mode, size, nrows, iconSize, widgetAnchor, menuAnchor, activate, blockAutohide } = this;
		if (state.appearance === AppearanceType.Buttons) {
			// XFCE_PANEL_PLUGIN_MODE_DESKBAR packs a grid of nrows columns
			const panelRows = mode === 2 ? nrows : 0;
			const orientation = mode === 0 ? 'horizontal' : 'vertical';
			const grid = panelRows ? new GtkGrid({ visible: true }) : undefined;
			const box = grid ?? new GtkBox({ visible: true, orientation });
			this.content = box;
			this.add(box);
			let left = 0, top = 0;
			// actions_plugin_size_changed: square buttons of size / nrows
			const maxSize = Math.trunc(size / nrows);
			for (const item of state.items) {
				let widget: GtkWidget;
				if (item.type === ActionType.Separator) {
					widget = new GtkSeparator({ visible: true, orientation });
				} else {
					const button = new GtkButton({ visible: true, relief: 'none', sensitive: item.allowed, 'tooltip-text': item.label });
					button.addCssClass('panel-convenience-button');
					button.setSizeRequest(maxSize, maxSize);
					button.add(new GtkImage({ visible: true, src: item.icon, 'pixel-size': iconSize }));
					button.connect('clicked', () => activate(item.name));
					widget = button;
				}
				if (!grid) (box as GtkBox).packStart(widget, false, false);
				else if (item.type === ActionType.Separator) {
					if (left > 0) top++;
					grid.attach(widget, 0, top, panelRows, 1);
					left = 0;
					top++;
				} else {
					grid.attach(widget, left, top, 1, 1);
					left++;
					if (left >= panelRows) {
						left = 0;
						top++;
					}
				}
			}
			return;
		}
		const button = new GtkToggleButton({ visible: true, name: 'actions-button', relief: 'none' });
		button.addCssClass('panel-arrow-button');
		button.addCssClass('panel-actions-button');
		button.add(new GtkLabel({ visible: true, label: state.title, angle: mode === 1 ? 270 : 0, ellipsize: mode === 2 ? 'end' : 'none' }));
		this.content = button;
		this.add(button);
		// actions_plugin_menu: "toggled" pops up only when becoming active
		button.connect('toggled', () => {
			if (!button.getActive()) return;
			if (!this.menu) {
				const menu = new GtkMenu();
				for (const item of state.items) {
					if (item.type === ActionType.Separator) {
						menu.append(new GtkSeparator({ visible: true }));
						continue;
					}
					// panel_image_menu_item_new_with_mnemonic (actions.c:1237)
					const mi = new GtkImageMenuItem({ visible: true, label: item.mnemonic, 'use-underline': true, src: item.menuIcon, sensitive: item.allowed });
					mi.connect('activate', () => activate(item.name));
					menu.append(mi);
				}
				// actions_plugin_menu_deactivate
				menu.connect('deactivate', () => {
					button.setActive(false);
					blockAutohide(false);
				});
				this.menu = menu;
			}
			blockAutohide(true);
			this.menu.popupAtWidget(button, widgetAnchor, menuAnchor);
		});
	}
	override destroy(): void {
		this.menu?.popdown();
		this.menu?.destroy();
		super.destroy();
	}
}

// xfce_message_dialog_new (NULL, display_name, "dialog-question", question,
// status, _Cancel, XFCE_BUTTON_TYPE_MIXED icon + mnemonic ACCEPT), default
// ACCEPT, keep above. panel_utils_gtk_dialog_find_label_by_text finds the
// status label the timer rewrites.
export class ActionConfirmationView extends GtkDialog {
	private readonly status: GtkLabel;
	constructor(state: ActionConfirmation, respond: (accept: boolean) => void) {
		super({ title: state.title, modal: true, 'keep-above': true, resizable: false, visible: true, 'skip-taskbar-hint': true });
		const row = new GtkBox({ visible: true, orientation: 'horizontal', spacing: 12, 'margin-start': 6, 'margin-end': 6, 'margin-top': 6, 'margin-bottom': 6 });
		row.packStart(new GtkImage({ visible: true, 'icon-name': 'dialog-question', 'pixel-size': 48, valign: 'start' }), false, false);
		const text = new GtkBox({ visible: true, orientation: 'vertical', spacing: 6 });
		const primary = new GtkLabel({ visible: true, label: state.question, wrap: true, xalign: 0 });
		primary.element.style.fontWeight = 'bold';
		text.packStart(primary, false, false);
		this.status = new GtkLabel({ visible: true, label: state.status, wrap: true, xalign: 0 });
		text.packStart(this.status, false, false);
		row.packStart(text, true, true);
		this.getContentArea().packStart(row, true, true);
		this.addButton('Cancel', -6);
		const accept = this.addButton(mnemonicText(state.mnemonic), -3);
		if (state.icon) accept.setProperty('image', new GtkImage({ visible: true, src: state.icon, 'pixel-size': 16 }));
		this.setDefaultResponse(-3);
		let answered = false;
		const answer = (value: boolean) => {
			if (answered) return;
			answered = true;
			respond(value);
		};
		this.connect('response', (_, response: number) => answer(response === -3));
		this.connect('destroy', () => answer(false));
	}
	updateConfirmation(state: ActionConfirmation): void { this.status.setText(state.status); }
}

// the actions-treeview of actions-dialog.glade: reorderable, a "Visible"
// toggle column on COLUMN_VISIBLE and an "Action" markup column on
// COLUMN_DISPLAY_NAME, over the items-store (visible, display name, name,
// type).
export class ActionsItemsView extends GtkScrolledWindow {
	private readonly store = new GtkListStore(['boolean', 'string', 'string', 'number']);
	// actions_plugin_configure_plugin connects row-inserted only after it
	// filled the store; a refill here must not save either.
	private filling = false;
	constructor(store: (rows: ActionsStoreRow[]) => void) {
		super({ visible: true, 'hscrollbar-policy': 'never', 'vscrollbar-policy': 'automatic', 'min-content-height': 200, vexpand: true, 'shadow-type': 'etched-in' });
		const view = new GtkTreeView({ visible: true, model: this.store, 'headers-visible': true, reorderable: true });
		const visible = new GtkTreeViewColumn({ title: 'Visible', toggleColumn: 0 });
		// actions_plugin_configure_visible_toggled: flip COLUMN_VISIBLE in
		// place, then actions_plugin_configure_store
		visible.connect('toggled', (_: unknown, path: number[]) => {
			const iter = this.store.getIter(path);
			if (!iter) return;
			const rows = actionsConfigureVisibleToggled(this.storeRows(), path[0]);
			this.store.set(iter, 0, rows[path[0]].visible);
			store(this.storeRows());
		});
		view.appendColumn(visible);
		view.appendColumn(new GtkTreeViewColumn({ title: 'Action', markupColumn: 1, expand: true }));
		// "save on dnd changes": a row drag inserts the copy, then deletes
		// the source; the idle reads the store after both.
		this.store.connect('row-inserted', () => {
			if (this.filling) return;
			// actions_plugin_configure_store_idle
			setTimeout(() => store(this.storeRows()), 0);
		});
		this.add(view);
	}
	setItems(items: readonly string[]): void {
		this.filling = true;
		try {
			this.store.clear();
			for (const row of actionsConfigureRows(items)) this.store.append([row.visible, row.displayName, row.name, row.type]);
		} finally { this.filling = false; }
	}
	// the rows actions_plugin_configure_store walks, in store order
	private storeRows(): ActionsStoreRow[] {
		return this.store.getRows().map(iter => ({
			visible: Boolean(this.store.get(iter, 0)), displayName: String(this.store.get(iter, 1) ?? ''),
			name: String(this.store.get(iter, 2) ?? ''), type: this.store.get<ActionType>(iter, 3),
		}));
	}
}
