// xfce4-panel e801d6e2, plugins/systray/sn-dialog.c and
// common/resources/sn-dialog.glade (the "Status Tray Items" dialog).
// Copyright (c) 2017 Viktor Odintsev <ninetls@xfce.org>. GPL-2.0-or-later.
// Bound properties are written through the plugin-property path; list
// edits go to the worker SnConfig as plugin events.
import {
	GtkBox, GtkButton, GtkCheckButton, GtkDialog, GtkFrame, GtkGrid, GtkImage, GtkLabel, GtkListStore, GtkRevealer,
	GtkScrolledWindow, GtkSpinButton, GtkStack, GtkStackSwitcher, GtkSwitch, GtkTreeView, GtkTreeViewColumn, type GtkWidget,
} from '../../../../vgtk/index.ts';
import type { ConfiguredPlugin } from '../../panel-application.ts';
import { DEFAULT_ICON_SIZE, SnItemType } from './sn-config.ts';
import type { SnDialogRow } from './sn-dialog.ts';
import type { SnState } from './sn-plugin.ts';
import { HAVE_DBUSMENU, WINDOWING_IS_X11 } from './sn-util.ts';

export const COLUMN_ICON = 0, COLUMN_TITLE = 1, COLUMN_HIDDEN = 2, COLUMN_TIP = 3;
// GtkResponseType values used by xfce_dialog_confirm
const GTK_RESPONSE_NO = -9, GTK_RESPONSE_YES = -8;

export interface SnDialogCallbacks {
	property(key: string, value: number | boolean): void;
	event(name: string, value: string): void;
	presentTransient(dialog: GtkDialog): void;
	themeScope?: string;
}

function frame(title: string, child: GtkWidget, leftPadding = 12): GtkFrame {
	const result = new GtkFrame({label: title, 'shadow-type': 'none', visible: true});
	result.element.style.setProperty('--vgtk-frame-label-weight', 'bold');
	// GtkAlignment top-padding 6, left-padding 12
	child.setProperty('margin-top', 6);
	child.setProperty('margin-start', leftPadding);
	result.add(child);
	return result;
}

function strip(label: string): string {
	return label.replace('_', '');
}

interface ItemList {
	type: SnItemType;
	store: GtkListStore;
	treeview: GtkTreeView;
	up: GtkButton;
	down: GtkButton;
	rows: SnDialogRow[];
}

export class SnDialogView extends GtkDialog {
	private readonly autoSize: GtkSwitch;
	private readonly sizeSpinbutton: GtkSpinButton;
	private readonly sizeRevealer: GtkRevealer;
	private readonly checks = new Map<string, GtkCheckButton>();
	private readonly lists: ItemList[] = [];
	private readonly snBox: GtkBox;
	private readonly systrayFrame: GtkFrame;
	private readonly stackSwitcher: GtkStackSwitcher;
	private updating = false;
	private iconSize = DEFAULT_ICON_SIZE;

	// sn_dialog_new and sn_dialog_build
	constructor(readonly plugin: ConfiguredPlugin, state: SnState | undefined, private readonly callbacks: SnDialogCallbacks) {
		super({title: 'Status Tray Items', 'default-width': 420, 'default-height': 480, 'icon-name': 'org.xfce.panel.systray', visible: true});
		const area = this.getContentArea();
		area.setProperty('spacing', 2);
		Object.assign(area.element.style, {minWidth: '0', minHeight: '0'});
		this.getActionArea().element.style.padding = '6px 12px 12px 12px';

		const close = this.addButton('Close', 0);
		close.setProperty('image', new GtkImage({'icon-name': 'window-close-symbolic', 'pixel-size': 16, visible: true}));
		const clear = new GtkButton({label: 'Clear Known Items', visible: true, 'tooltip-text': 'Resets the list of items and their visibility settings'});
		clear.setProperty('image', new GtkImage({'icon-name': 'edit-clear-symbolic', 'pixel-size': 16, visible: true}));
		this.getActionArea().packStart(clear, false, false);
		this.getActionArea().setChildSecondary(clear, true);
		this.connect('response', () => this.destroy());

		const vbox1 = new GtkBox({orientation: 'vertical', spacing: 18, 'border-width': 12, visible: true});
		area.packStart(vbox1, true, true);

		// frame2 "Icons"
		const grid = new GtkGrid({visible: true});
		grid.attach(new GtkLabel({label: strip('Adjust size _automatically'), halign: 'start', hexpand: true, visible: true}), 0, 0);
		this.autoSize = new GtkSwitch({halign: 'end', valign: 'center', visible: true});
		grid.attach(this.autoSize, 1, 0);
		this.sizeRevealer = new GtkRevealer({'margin-top': 6, 'reveal-child': true, visible: true});
		const hbox1 = new GtkBox({orientation: 'horizontal', spacing: 12, visible: true});
		hbox1.packStart(new GtkLabel({label: strip('_Fixed icon size (pixels):'), hexpand: true, xalign: 0, visible: true}), false, true);
		this.sizeSpinbutton = new GtkSpinButton({halign: 'end', valign: 'center', lower: 0, upper: 64, step: 1, numeric: true, visible: true});
		hbox1.packStart(this.sizeSpinbutton, false, true);
		this.sizeRevealer.add(hbox1);
		grid.attach(this.sizeRevealer, 0, 1, 2, 1);
		vbox1.packStart(frame('Icons', grid), false, true);

		// frame1 "Behavior"
		const vbox4 = new GtkBox({orientation: 'vertical', spacing: 6, visible: true});
		this.check(vbox4, 'single-row', 'Arrange _items in a single row', 'If enabled, ensure that the items are laid out in a single row');
		this.check(vbox4, 'hide-new-items', '_Hide items by default', 'When enabled, all new items will be marked as "Hidden"');
		this.check(vbox4, 'square-icons', '_Square items', 'Item buttons will take a square when it\'s possible');
		vbox1.packStart(frame('Behavior', vbox4), false, true);

		// items_stack and its switcher
		const stack = new GtkStack({'transition-type': 'slide-left-right', visible: true});
		this.stackSwitcher = new GtkStackSwitcher({halign: 'center', visible: true});
		vbox1.packStart(this.stackSwitcher, false, true);
		vbox1.packStart(stack, true, true);

		this.snBox = new GtkBox({orientation: 'vertical', spacing: 18, visible: true});
		this.snBox.packStart(frame('Known Items', this.itemList(SnItemType.Default), 0), true, true);
		const vbox3 = new GtkBox({orientation: 'vertical', spacing: 6, visible: true});
		this.check(vbox3, 'menu-is-primary', '_Menu is primary action', 'Left click will always display the menu for item');
		this.check(vbox3, 'symbolic-icons', '_Request symbolic icons', 'Load symbolic icons if available');
		this.snBox.packStart(frame('Features', vbox3), false, true);
		stack.addTitled(this.snBox, 'Status Notifiers', 'Status Notifiers');

		this.systrayFrame = frame('Known Items', this.itemList(SnItemType.Legacy), 0);
		stack.addTitled(this.systrayFrame, 'Systray Icons', 'Systray Icons');
		this.stackSwitcher.setStack(stack);

		// bindings: g_object_bind_property (SYNC_CREATE | BIDIRECTIONAL)
		this.sizeSpinbutton.connect('value-changed', () => {
			if (!this.updating) this.callbacks.property('icon-size', this.sizeSpinbutton.getValueAsInt());
		});
		this.updateProperties(plugin.properties);
		if (this.iconSize === 0) {
			this.updating = true;
			this.autoSize.setActive(true);
			this.updating = false;
			this.sizeRevealer.setRevealChild(false);
		}
		this.autoSize.connect('notify::active', () => { if (!this.updating) this.revealIconSize(); });

		clear.connect('clicked', () => this.clearClicked());

		const haveDbusmenu = state?.haveDbusmenu ?? HAVE_DBUSMENU;
		if (!haveDbusmenu) {
			this.snBox.setVisible(false);
			this.snBox.setProperty('no-show-all', true);
			this.stackSwitcher.setVisible(false);
		}
		if (!WINDOWING_IS_X11) {
			this.systrayFrame.setVisible(false);
			this.systrayFrame.setProperty('no-show-all', true);
			this.stackSwitcher.setVisible(false);
		}
		if (state) this.updateState(state);
	}

	private check(box: GtkBox, key: string, label: string, tooltip: string): void {
		const widget = new GtkCheckButton({label: strip(label), visible: true, 'tooltip-text': tooltip});
		box.packStart(widget, false, true);
		this.checks.set(key, widget);
		widget.connect('toggled', () => { if (!this.updating) this.callbacks.property(key, widget.getActive()); });
	}

	private itemList(type: SnItemType): GtkBox {
		const store = new GtkListStore(['string', 'string', 'boolean', 'string']);
		const treeview = new GtkTreeView({model: store, 'headers-visible': true, 'selection-mode': 'single', visible: true, vexpand: true});
		treeview.appendColumn(new GtkTreeViewColumn({title: '', textColumn: -1, iconColumn: COLUMN_ICON, iconSize: 16, width: 24}));
		treeview.appendColumn(new GtkTreeViewColumn({title: 'Item', textColumn: COLUMN_TITLE, expand: true}));
		const hidden = new GtkTreeViewColumn({title: 'Hidden', textColumn: -1, toggleColumn: COLUMN_HIDDEN});
		treeview.appendColumn(hidden);
		const scrolled = new GtkScrolledWindow({'hscrollbar-policy': 'never', 'shadow-type': 'in', hexpand: true, vexpand: true, visible: true});
		scrolled.add(treeview);
		const up = new GtkButton({visible: true, 'tooltip-text': 'Move the selected item one row up'});
		up.add(new GtkImage({'icon-name': 'go-up-symbolic', 'pixel-size': 16, visible: true}));
		const down = new GtkButton({visible: true, 'tooltip-text': 'Move the selected item one row down'});
		down.add(new GtkImage({'icon-name': 'go-down-symbolic', 'pixel-size': 16, visible: true}));
		const buttons = new GtkBox({orientation: 'vertical', visible: true});
		buttons.addCssClass('linked');
		buttons.packStart(up, false, true);
		buttons.packStart(down, false, true);
		const hbox = new GtkBox({orientation: 'horizontal', spacing: 6, vexpand: true, visible: true});
		hbox.packStart(scrolled, true, true);
		hbox.packStart(buttons, false, true);
		const list: ItemList = {type, store, treeview, up, down, rows: []};
		this.lists.push(list);
		treeview.setTooltipColumn(COLUMN_TIP);
		treeview.connect('selection-changed', () => this.selectionChanged(list));
		this.selectionChanged(list);
		hidden.connect('toggled', (_: unknown, path: number[]) => this.hiddenToggled(list, path));
		up.connect('clicked', () => this.itemUpClicked(list));
		down.connect('clicked', () => this.itemDownClicked(list));
		return hbox;
	}

	private selectedPosition(list: ItemList): number {
		const path = list.treeview.getSelectedPaths()[0];
		return path !== undefined && path.length > 0 ? path[0] : -1;
	}

	selectionChanged(list: ItemList): void {
		const position = this.selectedPosition(list);
		const count = position >= 0 ? list.rows.length : 0;
		list.up.setSensitive(position > 0);
		list.down.setSensitive(position + 1 < count);
	}

	hiddenToggled(list: ItemList, path: readonly number[]): void {
		const row = list.rows[path[0]];
		if (!row) return;
		// insert value (we need to update it)
		const hidden = !row.hidden;
		// update box and store with new state
		this.callbacks.event('hidden', JSON.stringify([list.type, row.tip, hidden]));
		row.hidden = hidden;
		const iter = list.store.getIter([path[0]]);
		if (iter) list.store.set(iter, COLUMN_HIDDEN, hidden);
	}

	private swapRows(list: ItemList, prev: number, index: number): void {
		const a = list.rows[prev], b = list.rows[index];
		list.rows[prev] = b;
		list.rows[index] = a;
		const iterPrev = list.store.getIter([prev]), iter = list.store.getIter([index]);
		for (const [target, row] of [[iterPrev, b], [iter, a]] as const) {
			if (!target) continue;
			list.store.set(target, COLUMN_ICON, row.icon);
			list.store.set(target, COLUMN_TITLE, row.title);
			list.store.set(target, COLUMN_HIDDEN, row.hidden);
			list.store.set(target, COLUMN_TIP, row.tip);
		}
		// do a matching operation on SnConfig
		this.callbacks.event('swap', JSON.stringify([list.type, a.tip, b.tip]));
	}

	itemUpClicked(list: ItemList): void {
		const index = this.selectedPosition(list);
		if (index < 0) return;
		// the row before the selected one; none for the first row
		if (index === 0) return;
		this.swapRows(list, index - 1, index);
		list.treeview.selectPath([index - 1]);
	}

	itemDownClicked(list: ItemList): void {
		const index = this.selectedPosition(list);
		if (index < 0 || index + 1 >= list.rows.length) return;
		this.swapRows(list, index, index + 1);
		list.treeview.selectPath([index + 1]);
	}

	// xfce_dialog_confirm (parent, "edit-clear", "Clear", NULL, question)
	clearClicked(): void {
		const confirm = new GtkDialog({title: 'Question', modal: true, 'icon-name': 'dialog-question', visible: true});
		const content = new GtkBox({orientation: 'horizontal', spacing: 12, 'border-width': 6, visible: true});
		content.packStart(new GtkImage({'icon-name': 'dialog-question', 'pixel-size': 48, visible: true}), false, false);
		content.packStart(new GtkLabel({label: 'Are you sure you want to clear the list of known items?', wrap: true, xalign: 0, visible: true}), true, true);
		confirm.getContentArea().packStart(content, true, true);
		confirm.addButton('Cancel', GTK_RESPONSE_NO);
		const yes = confirm.addButton('Clear', GTK_RESPONSE_YES);
		yes.setProperty('image', new GtkImage({'icon-name': 'edit-clear', 'pixel-size': 16, visible: true}));
		confirm.setDefaultResponse(GTK_RESPONSE_YES);
		confirm.connect('response', (_: unknown, response: number) => {
			// sn_config_items_clear and sn_config_legacy_items_clear; the
			// stores are refilled from the state the worker sends back
			if (response === GTK_RESPONSE_YES) this.callbacks.event('clear', '[]');
			confirm.destroy();
		});
		this.callbacks.presentTransient(confirm);
	}

	revealIconSize(): void {
		const active = this.autoSize.getActive();
		const iconSize = active ? 0 : DEFAULT_ICON_SIZE;
		this.sizeRevealer.setRevealChild(!active);
		// the spin button binding writes icon-size
		this.sizeSpinbutton.setValue(iconSize);
	}

	// config to widget direction of the bindings
	updateProperties(properties: ConfiguredPlugin['properties']): void {
		this.updating = true;
		try {
			const size = properties['icon-size'];
			this.iconSize = typeof size === 'number' ? size : DEFAULT_ICON_SIZE;
			this.sizeSpinbutton.setValue(this.iconSize);
			for (const [key, widget] of this.checks) widget.setActive(properties[key] === true);
		} finally { this.updating = false; }
	}

	// sn_dialog_update_names on both stores, keeping the selection
	updateState(state: SnState): void {
		for (const list of this.lists) {
			const rows = list.type === SnItemType.Default ? state.items : state.legacyItems;
			if (JSON.stringify(rows) === JSON.stringify(list.rows)) continue;
			const position = this.selectedPosition(list);
			const selected = position >= 0 ? list.rows[position]?.tip : undefined;
			list.rows = rows.map(row => ({...row}));
			list.store.clear();
			for (const row of list.rows) list.store.append([row.icon, row.title, row.hidden, row.tip]);
			const index = selected === undefined ? -1 : list.rows.findIndex(row => row.tip === selected);
			if (index >= 0) list.treeview.selectPath([index]);
			this.selectionChanged(list);
		}
	}
}
