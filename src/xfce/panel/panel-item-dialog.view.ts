// xfce4-panel e801d6e2, panel/panel-item-dialog.c: the widgets that
// panel_item_dialog_init creates, built with vgtk.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>; GPL-2.0-or-later.
import {
	GtkDialog, GtkBox, GtkLabel, GtkEntry, GtkScrolledWindow, GtkTreeView, GtkTreeViewColumn, GtkListStore, GtkImage,
	dragSourceSet, dragDestSet,
} from '../../vgtk/index.ts';
import {
	PanelItemDialog, panelItemDialogTextRenderer, GTK_RESPONSE_OK, GTK_RESPONSE_HELP, GTK_RESPONSE_CLOSE,
	type ItemDialogRow, type ItemDialogWidgets,
} from './panel-item-dialog.ts';

// panel-item-dialog.c BORDER
const BORDER = 6;

// gtk_drag_source_set target and the GTK_TARGET_SAME_APP drop target
export const DRAG_TARGET_PLUGIN_NAME = 'xfce-panel/plugin-name';
export const DROP_TARGET_PLUGIN_WIDGET = 'xfce-panel/plugin-widget';

export class PanelItemDialogView implements ItemDialogWidgets {
	readonly dialog: GtkDialog;
	private readonly addButton;
	private readonly entry: GtkEntry;
	private readonly treeView: GtkTreeView;
	// icon url, markup, separator flag, COLUMN_SENSITIVE, COLUMN_TOOLTIP
	private readonly filter = new GtkListStore(['string', 'string', 'boolean', 'boolean', 'string']);
	private visible: ItemDialogRow[] = [];
	private dragIcon: string | null = null;
	constructor(private readonly model: PanelItemDialog, private readonly iconUrl: (name: string) => string) {
		const dialog = new GtkDialog({ title: 'Add New Items', 'icon-name': 'list-add', 'default-width': 380, 'default-height': 460, visible: true });
		this.dialog = dialog;
		dialog.getActionArea().element.style.padding = '6px 12px 12px 12px';

		this.addButton = dialog.addButton('Add', GTK_RESPONSE_OK);
		this.addButton.setProperty('image', new GtkImage({ 'icon-name': 'list-add', 'pixel-size': 16, visible: true }));
		const help = dialog.addButton('Help', GTK_RESPONSE_HELP);
		help.setProperty('image', new GtkImage({ 'icon-name': 'help-browser', 'pixel-size': 16, visible: true }));
		const close = dialog.addButton('Close', GTK_RESPONSE_CLOSE);
		close.setProperty('image', new GtkImage({ 'icon-name': 'window-close-symbolic', 'pixel-size': 16, visible: true }));
		dialog.setDefaultResponse(GTK_RESPONSE_CLOSE);
		dialog.connect('response', (_sender, response: number) => model.response(response));

		const mainVbox = new GtkBox({ orientation: 'vertical', spacing: BORDER * 2, 'border-width': BORDER, visible: true });
		Object.assign(mainVbox.element.style, { minWidth: '0', minHeight: '0' });
		Object.assign(dialog.getContentArea().element.style, { minWidth: '0', minHeight: '0' });
		dialog.getContentArea().add(mainVbox);

		// search widget
		const hbox = new GtkBox({ orientation: 'horizontal', spacing: BORDER, visible: true });
		mainVbox.packStart(hbox, false, false);
		hbox.packStart(new GtkLabel({ label: 'Search:', xalign: 1, visible: true }), false, false);
		this.entry = new GtkEntry({ 'tooltip-text': 'Enter search phrase here', visible: true, hexpand: true });
		Object.assign(this.entry.element.style, { minWidth: '0', flex: '1 1 auto' });
		this.entry.setIconFromIconName('primary', 'edit-find');
		hbox.packStart(this.entry, true, true);

		// scroller
		const scroll = new GtkScrolledWindow({ 'hscrollbar-policy': 'automatic', 'vscrollbar-policy': 'automatic', 'shadow-type': 'in', vexpand: true, visible: true });
		Object.assign(scroll.element.style, { minWidth: '0', minHeight: '0' });
		mainVbox.packStart(scroll, true, true);

		// treeview over the filter model
		this.treeView = new GtkTreeView({ model: this.filter, 'headers-visible': false, 'enable-search': false, visible: true });
		this.treeView.setTooltipColumn(4);
		this.treeView.setRowSeparatorFunc((store, iter) => Boolean(store.get(iter, 2)));
		scroll.add(this.treeView);
		this.entry.connect('changed', () => { this.refilter(); model.selectionChanged(); });
		this.treeView.connect('selection-changed', () => model.selectionChanged());
		this.treeView.connect('row-activated', () => model.rowActivated());

		// signals for treeview dnd
		dragSourceSet(this.treeView, () => {
			model.dragBegin();
			const name = model.dragDataGet();
			return name !== undefined ? { type: DRAG_TARGET_PLUGIN_NAME, value: name } : undefined;
		});

		// remove plugin when dropping it back in the treeview
		dragDestSet(this.treeView, [DROP_TARGET_PLUGIN_WIDGET], drop => model.dragDataReceived(Number(drop.data.value)));

		// icon renderer, GTK_ICON_SIZE_DND, "sensitive" COLUMN_SENSITIVE
		this.treeView.appendColumn(new GtkTreeViewColumn({ title: '', textColumn: -1, iconColumn: 0, iconSize: 32, sensitiveColumn: 3 }));

		// text renderer, "sensitive" COLUMN_SENSITIVE
		this.treeView.appendColumn(new GtkTreeViewColumn({ title: '', textColumn: -1, markupColumn: 1, sensitiveColumn: 3, expand: true, ellipsize: 'end' }));
	}
	setAddSensitive(sensitive: boolean): void { this.addButton.setSensitive(sensitive); }
	getSearchText(): string { return this.entry.getText(); }
	// gtk_tree_model_filter_refilter
	refilter(): void {
		const selected = this.getSelectedRow();
		this.visible = this.model.visibleRows();
		this.filter.clear();
		for (const row of this.visible) {
			this.filter.append([row.iconName ? this.iconUrl(row.iconName) : '', panelItemDialogTextRenderer(row) ?? '',
				row.module === null, row.sensitive, row.tooltip]);
		}
		const index = selected ? this.visible.indexOf(selected) : -1;
		if (index >= 0) this.treeView.selectPath([index]);
	}
	getSelectedRow(): ItemDialogRow | undefined {
		const path = this.treeView.getSelectedPaths()[0];
		return path ? this.visible[path[0]] : undefined;
	}
	present(): void { this.dialog.present(); }
	destroy(): void { this.dialog.destroy(); }
	setDragIcon(iconName: string | null): void { this.dragIcon = iconName; }
	getDragIcon(): string | null { return this.dragIcon; }
	hasIcon(iconName: string): boolean { return this.iconUrl(iconName) !== ''; }
}
