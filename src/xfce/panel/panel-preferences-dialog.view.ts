// xfce4-panel e801d6e2, common/resources/panel-preferences-dialog.glade and
// the view side of panel/panel-preferences-dialog.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>; GPL-2.0-or-later.
//
// PreferencesGlade builds the glade object tree with vgtk widgets and hands
// it to PanelPreferencesDialog as its PreferencesBuilder. ItemListWidget
// renders libxfce4ui's XfceItemListView. PanelDialogsHost owns the
// PanelWindow proxies, the PanelApplication calls of both dialogs and the
// messages to the worker; panel.view.ts creates one host.
import {
	GObject, GtkDialog, GtkBox, GtkButton, GtkCheckButton, GtkComboBoxText, GtkGrid, GtkLabel, GtkNotebook, GtkScale,
	GtkSpinButton, GtkSwitch, GtkListStore, GtkTreeView, GtkTreeViewColumn, GtkFileChooserButton, GtkFileChooserDialog,
	GtkColorButton, GtkRevealer, GtkInfoBar, GtkImage, GtkSeparator, GtkScrolledWindow, GtkMenu, GtkMenuItem, GtkAdjustment,
	GtkMessageDialog, GtkEntry, type GdkRGBA, type GtkWidget, type MonitorInfo, type TreePath, type TreeRowDragData,
} from '../../vgtk/index.ts';
import { defaultThemeScope } from '../../vgtk/theme/scope.ts';
import type { ConfiguredPanel, PanelConfiguration, PanelConfigValue } from './panel-application.ts';
import {
	PanelPreferencesDialog, XfceItemListView, panelPreferencesDialogShow, panelPreferencesDialogShowFromId,
	panelPreferencesDialogSingleton, panelPreferencesDialogVisible, XFCE_ITEM_LIST_MODEL_COLUMN_ICON,
	XFCE_ITEM_LIST_MODEL_COLUMN_NAME, XFCE_ITEM_LIST_MODEL_COLUMN_TOOLTIP, XFCE_ITEM_LIST_MODEL_COLUMN_ACTIVE, RESPONSE_CLOSE, RESPONSE_HELP,
	type XfceItemListStore, type ItemListAction, type ItemListSelection, type PreferencesApplication, type PreferencesBuilder,
	type PreferencesIcon, type PreferencesItem, type PreferencesWindow, type PrefsDialogWindow, type PrefsObject,
} from './panel-preferences-dialog.ts';
import {
	DesktopItemDialogFactory, panelItemDialogShow, panelItemDialogSingleton, panelItemDialogVisible,
	type ItemDialogApplication, type PanelDialogData,
} from './panel-item-dialog.ts';
import { PanelItemDialogView } from './panel-item-dialog.view.ts';
import { panelTicTacToeShow } from './panel-tic-tac-toe.view.ts';
import { pluginTitles } from './plugin-properties.view.ts';

// GtkComboBox with a GtkListStore model, the active iter as a row index.
// The cell renderer shows `textColumn` of each row.
class ComboStore extends GObject {
	private rows: unknown[][] = [];
	constructor(readonly combo: StoreCombo, private readonly textColumn: number) {
		super();
		combo.store = this;
	}
	clear(): void {
		this.rows = [];
		this.combo.removeAll();
	}
	insertWithValues(position: number, values: unknown[]): number {
		if (position < 0 || position > this.rows.length) position = this.rows.length;
		this.rows.splice(position, 0, values);
		if (position === this.rows.length - 1) {
			this.combo.append(String(position), String(values[this.textColumn] ?? ''));
		} else {
			const active = this.combo.getActive();
			this.combo.removeAll();
			this.rows.forEach((row, i) => this.combo.append(String(i), String(row[this.textColumn] ?? '')));
			this.combo.setActive(active >= position ? active + 1 : active);
		}
		return position;
	}
	get(index: number, column: number): unknown { return this.rows[index]?.[column]; }
	getNRows(): number { return this.rows.length; }
}

class StoreCombo extends GtkComboBoxText {
	store?: ComboStore;
	getActive(): number { return this.getProperty<number>('active'); }
	setActive(index: number): void { this.setProperty('active', index); }
}

// gtk_switch_set_state also sets active, which emits state-set
class StateSwitch extends GtkSwitch {
	getState(): boolean { return this.getProperty<boolean>('state'); }
	setState(state: boolean): void {
		if (this.getState() === state) return;
		this.setProperty('state', state);
		this.setActive(state);
	}
}

// gtk_color_button_set_rgba ignores NULL (g_return_if_fail), which is what
// an unset background-rgba binds
class RgbaButton extends GtkColorButton {
	override setProperty(name: string, value: unknown): void {
		if (name === 'rgba' && value == null) return;
		super.setProperty(name, value);
	}
}

// GtkFileChooser set_uri on the file chooser button
class UriChooserButton extends GtkFileChooserButton {
	setUri(uri: string): void {
		let path = '';
		if (uri.startsWith('file://')) {
			try { path = decodeURIComponent(uri.slice(7)); } catch { path = ''; }
		} else if (uri.startsWith('/')) {
			path = uri;
		}
		this.setProperty('filename', path);
	}
}

// The GtkTreeDragSource and GtkTreeDragDest of xfce-item-list-model.c over
// the rows the tree view shows: a drop moves the item in the
// XfceItemListStore (xfce_item_list_model_move) and reports no inserted
// row, so the view never deletes the source.
class ItemListRows extends GtkListStore {
	constructor(private readonly items: () => XfceItemListStore | undefined) { super(['string', 'string', 'string', 'boolean']); }
	override rowDraggable(_path: TreePath): boolean { return true; }
	override dragDataDelete(_path: TreePath): boolean { return false; }
	// xfce_item_list_model_get_dnd_indexes
	private dndIndexes(dest: TreePath, data: TreeRowDragData): { source: number; dest: number } | undefined {
		if (data.path.length !== 1) return;
		const source = data.path[0];
		// a drop between items can come as a depth 2 path
		if (dest.length !== 1 && dest.length !== 2) return;
		let index = dest[0];
		// GTK assumes the source row has been removed
		if (index > source) index--;
		const n = this.items()?.getNItems() ?? 0;
		return index >= 0 && index < n && source >= 0 && source < n ? { source, dest: index } : undefined;
	}
	override dragDataReceived(dest: TreePath, data: TreeRowDragData): boolean {
		const indexes = this.dndIndexes(dest, data);
		if (indexes) this.items()?.move(indexes.source, indexes.dest);
		return false;
	}
	override rowDropPossible(dest: TreePath, data: TreeRowDragData): boolean {
		return this.dndIndexes(dest, data) !== undefined;
	}
}

// the view of the item list, translated from xfce-item-list-view.c init
// and recreate_buttons; actions come from XfceItemListView
export class ItemListWidget extends GtkBox implements ItemListSelection {
	readonly view: XfceItemListView;
	readonly treeView: GtkTreeView;
	// icon url, name markup, tooltip, XFCE_ITEM_LIST_MODEL_COLUMN_ACTIVE
	private readonly rows = new ItemListRows(() => this.view.getModel());
	private readonly vbox: GtkBox;
	private buttonsVbox?: GtkBox;
	private buttonsHbox?: GtkBox;
	private buttons: { action: ItemListAction; button: GtkButton }[] = [];
	private readonly iconUrl: (icon: PreferencesIcon) => string;
	constructor(iconUrl: (icon: PreferencesIcon) => string, private readonly themeScope?: string) {
		super({ orientation: 'horizontal', spacing: 6, visible: true });
		this.iconUrl = iconUrl;
		this.vbox = new GtkBox({ orientation: 'vertical', spacing: 0, visible: true });
		this.packStart(this.vbox, true, true);
		const scrwin = new GtkScrolledWindow({ 'hscrollbar-policy': 'automatic', 'vscrollbar-policy': 'automatic', 'shadow-type': 'in', hexpand: true, vexpand: true, visible: true });
		this.vbox.packStart(scrwin, true, true);
		this.treeView = new GtkTreeView({ model: this.rows, 'headers-visible': false, 'selection-mode': 'multiple', visible: true });
		this.treeView.setTooltipColumn(2);
		// XFCE_ITEM_LIST_VIEW_COLUMN_ICON with "stock-size" GTK_ICON_SIZE_LARGE_TOOLBAR (24px)
		this.treeView.appendColumn(new GtkTreeViewColumn({ title: '', textColumn: -1, iconColumn: 0, iconSize: 24 }));
		// XFCE_ITEM_LIST_VIEW_COLUMN_NAME: "markup" NAME, "sensitive" ACTIVE
		this.treeView.appendColumn(new GtkTreeViewColumn({ title: 'Name', textColumn: -1, markupColumn: 1, sensitiveColumn: 3, expand: true, ellipsize: 'end' }));
		scrwin.add(this.treeView);
		this.view = new XfceItemListView(this);
		this.treeView.connect('selection-changed', () => this.view.selectionChanged());
		this.treeView.connect('row-activated', () => this.view.rowActivate());
		this.treeView.element.addEventListener('keyup', event => this.view.keyReleased(event.key));
		this.treeView.element.addEventListener('contextmenu', event => this.popupContextMenu(event));
		this.view.connect('menu-changed', () => this.recreateButtons());
		this.view.connect('actions-changed', () => this.syncActions());
		this.view.connect('model-changed', () => this.syncRows());
	}
	// GtkTreeView over the XfceItemListStore: icon, markup, tooltip, active
	private syncRows(): void {
		const model = this.view.getModel();
		const selected = this.getSelectedRows();
		this.rows.clear();
		for (let i = 0; i < (model?.getNItems() ?? 0); i++) {
			const icon = model!.getItemValue(i, XFCE_ITEM_LIST_MODEL_COLUMN_ICON) as PreferencesIcon | null;
			const tooltip = model!.getItemValue(i, XFCE_ITEM_LIST_MODEL_COLUMN_TOOLTIP);
			this.rows.append([icon ? this.iconUrl(icon) : '', String(model!.getItemValue(i, XFCE_ITEM_LIST_MODEL_COLUMN_NAME) ?? ''),
				tooltip == null ? null : String(tooltip), model!.test(i, XFCE_ITEM_LIST_MODEL_COLUMN_ACTIVE)]);
		}
		for (const index of selected) if (index < this.rows.getRows().length) this.treeView.selectPath([index]);
	}
	refreshIcons(): void { this.syncRows(); }
	getSelectedRows(): number[] { return this.treeView.getSelectedPaths().map(path => path[0]); }
	selectIndex(index: number): void { this.treeView.selectPath([index]); }
	unselectAll(): void { this.treeView.unselectAll(); }
	setCursor(index: number): void { this.treeView.setCursor([index]); }
	scrollToCell(index: number, useAlign: boolean): void { this.treeView.scrollToCell([index], undefined, useAlign, 0, 0); }
	// xfce_item_list_view_add_button
	private addButton(action: ItemListAction): void {
		let button: GtkButton;
		if (action.movement) {
			if (!this.buttonsVbox) {
				this.buttonsVbox = new GtkBox({ orientation: 'vertical', spacing: 0, visible: true, vexpand: false });
				this.buttonsVbox.addCssClass('linked');
				this.packStart(this.buttonsVbox, false, false);
			}
			button = new GtkButton({ visible: true });
			this.buttonsVbox.packStart(button, false, false);
		} else {
			if (!this.buttonsHbox) {
				this.buttonsHbox = new GtkBox({ orientation: 'horizontal', spacing: 0, visible: true });
				this.buttonsHbox.addCssClass('inline-toolbar');
				this.vbox.packStart(this.buttonsHbox, false, false);
			}
			// label-visibility defaults to FALSE: icon-only buttons
			button = new GtkButton({ visible: true });
			this.buttonsHbox.packStart(button, false, false);
		}
		if (action.tooltip) button.setProperty('tooltip-text', action.tooltip);
		if (action.iconName) {
			button.setProperty('image', new GtkImage({ 'icon-name': action.iconName, 'pixel-size': 16, visible: true }));
			button.setProperty('always-show-image', true);
		}
		button.connect('clicked', () => { if (action.enabled) action.activate(); });
		this.buttons.push({ action, button });
	}
	// xfce_item_list_view_recreate_buttons
	private recreateButtons(): void {
		this.buttonsVbox?.destroy();
		this.buttonsHbox?.destroy();
		this.buttonsVbox = this.buttonsHbox = undefined;
		this.buttons = [];
		// xfce_item_list_view_read_model_flags: XFCE_ITEM_LIST_MODEL_REORDERABLE
		// sets gtk_tree_view_set_reorderable as well as the move buttons
		this.treeView.setReorderable(this.view.reorderable);
		for (const action of this.view.menu) this.addButton(action);
		this.syncActions();
	}
	private syncActions(): void {
		for (const { action, button } of this.buttons) button.setSensitive(action.enabled);
	}
	// xfce_item_list_view_tree_button_pressed with GDK_BUTTON_SECONDARY
	private popupContextMenu(event: MouseEvent): void {
		event.preventDefault();
		const items = this.view.contextMenu();
		if (!items.length) return;
		const menu = new GtkMenu(this.themeScope ? { 'theme-scope': this.themeScope } : {});
		for (const action of items) {
			const item = new GtkMenuItem({ label: action.label.replace('_', ''), visible: true, sensitive: action.enabled });
			item.connect('activate', () => action.activate());
			menu.append(item);
		}
		menu.connect('deactivate', () => queueMicrotask(() => menu.destroy()));
		menu.popupAtPointer(event);
	}
}

// a bold section header of the glade grids
function header(text: string): GtkLabel {
	return new GtkLabel({ label: '<b>' + text + '</b>', 'use-markup': true, xalign: 0, visible: true });
}

function label(text: string, options: { indent?: boolean; hexpand?: boolean; visible?: boolean; noShowAll?: boolean } = {}): GtkLabel {
	return new GtkLabel({
		label: text.replace('_', ''),
		xalign: 0,
		'margin-start': options.indent === false ? 0 : 12,
		hexpand: options.hexpand ?? false,
		visible: options.visible ?? true,
		'no-show-all': options.noShowAll ?? false,
	});
}

export interface PanelProfileEntry {
	name: string;
	modified: string;
}

export interface PanelProfilesPayload {
	profiles: PanelProfileEntry[];
	current: Record<string, unknown>;
}

// Compact Panel Profiles (xfce4-panel-profiles) backup and restore dialog
class PanelProfilesDialog extends GtkDialog {
	private readonly store = new GtkListStore(['string', 'string']);
	private readonly treeView: GtkTreeView;
	private readonly nameEntry: GtkEntry;
	private readonly applyButton: GtkButton;
	private readonly deleteButton: GtkButton;
	private readonly statusLabel: GtkLabel;
	private currentConfig: Record<string, unknown> = {};
	constructor(private readonly actions: {
		save(name: string): void;
		apply(name: string): void;
		importProfile(name: string, properties: Record<string, unknown>): void;
		remove(name: string): void;
		reset(): void;
	}) {
		super({
			title: 'Panel Profiles',
			'icon-name': 'package-x-generic',
			'default-width': 360,
			'default-height': 340,
			modal: true,
			visible: true,
		});
		const close = this.addButton('Close', RESPONSE_CLOSE);
		close.setProperty('image', new GtkImage({ 'icon-name': 'window-close-symbolic', 'pixel-size': 16, visible: true }));
		close.setProperty('always-show-image', true);
		this.getActionArea().element.style.padding = '6px 12px 12px 12px';
		this.setDefaultResponse(RESPONSE_CLOSE);
		this.connect('response', () => this.destroy());

		const root = new GtkBox({ orientation: 'vertical', spacing: 8, 'border-width': 8, visible: true });
		Object.assign(root.element.style, { minWidth: '0', minHeight: '0' });
		this.getContentArea().element.style.minHeight = '0';
		this.getContentArea().packStart(root, true, true);

		const scrwin = new GtkScrolledWindow({ 'hscrollbar-policy': 'never', 'vscrollbar-policy': 'automatic', 'shadow-type': 'in', hexpand: true, vexpand: true, visible: true });
		this.treeView = new GtkTreeView({ model: this.store, 'headers-visible': true, 'selection-mode': 'single', visible: true });
		this.treeView.appendColumn(new GtkTreeViewColumn({ title: 'Configuration', textColumn: 0, expand: true, ellipsize: 'end' }));
		this.treeView.appendColumn(new GtkTreeViewColumn({ title: 'Date Modified', textColumn: 1 }));
		scrwin.add(this.treeView);
		root.packStart(scrwin, true, true);

		const saveRow = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true });
		this.nameEntry = new GtkEntry({ 'placeholder-text': 'Profile name', hexpand: true, visible: true });
		const saveButton = new GtkButton({ label: 'Save', 'tooltip-text': 'Save current panel configuration', visible: true });
		saveButton.setProperty('image', new GtkImage({ 'icon-name': 'document-save-symbolic', 'pixel-size': 16, visible: true }));
		saveButton.setProperty('always-show-image', true);
		const doSave = () => {
			const name = this.nameEntry.getText().trim() || ('Backup ' + new Date().toISOString().slice(0, 16).replace('T', ' '));
			this.nameEntry.setText('');
			this.actions.save(name);
			this.statusLabel.setProperty('label', 'Saved "' + name + '"');
		};
		saveButton.connect('clicked', doSave);
		this.nameEntry.connect('activate', doSave);
		saveRow.packStart(this.nameEntry, true, true);
		saveRow.packStart(saveButton, false, true);
		root.packStart(saveRow, false, true);

		const toolbar = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true });
		this.applyButton = new GtkButton({ label: 'Apply', 'tooltip-text': 'Apply selected configuration', sensitive: false, visible: true });
		this.applyButton.setProperty('image', new GtkImage({ 'icon-name': 'document-open-symbolic', 'pixel-size': 16, visible: true }));
		this.applyButton.setProperty('always-show-image', true);
		this.applyButton.connect('clicked', () => {
			const name = this.selectedName();
			if (!name) return;
			this.actions.apply(name);
			this.statusLabel.setProperty('label', 'Applied "' + name + '"');
		});
		const exportButton = new GtkButton({ label: 'Export', 'tooltip-text': 'Export current configuration to JSON', visible: true });
		exportButton.setProperty('image', new GtkImage({ 'icon-name': 'document-save-as-symbolic', 'pixel-size': 16, visible: true }));
		exportButton.setProperty('always-show-image', true);
		exportButton.connect('clicked', () => this.exportCurrent());
		const importButton = new GtkButton({ label: 'Import', 'tooltip-text': 'Import configuration from JSON', visible: true });
		importButton.setProperty('image', new GtkImage({ 'icon-name': 'document-revert-symbolic', 'pixel-size': 16, visible: true }));
		importButton.setProperty('always-show-image', true);
		importButton.connect('clicked', () => this.importFromFile());
		this.deleteButton = new GtkButton({ 'tooltip-text': 'Delete selected configuration', sensitive: false, visible: true });
		this.deleteButton.setProperty('image', new GtkImage({ 'icon-name': 'edit-delete-symbolic', 'pixel-size': 16, visible: true }));
		this.deleteButton.setProperty('always-show-image', true);
		this.deleteButton.connect('clicked', () => {
			const name = this.selectedName();
			if (!name) return;
			this.actions.remove(name);
			this.statusLabel.setProperty('label', 'Deleted "' + name + '"');
		});
		const resetButton = new GtkButton({ label: 'Reset', 'tooltip-text': 'Reset panel configuration to default', visible: true });
		resetButton.connect('clicked', () => {
			this.actions.reset();
			this.statusLabel.setProperty('label', 'Reset to default panel layout');
		});
		toolbar.packStart(this.applyButton, true, true);
		toolbar.packStart(exportButton, false, true);
		toolbar.packStart(importButton, false, true);
		toolbar.packStart(resetButton, false, true);
		toolbar.packStart(this.deleteButton, false, true);
		root.packStart(toolbar, false, true);

		this.statusLabel = new GtkLabel({ label: '', xalign: 0, visible: true });
		root.packStart(this.statusLabel, false, true);

		this.treeView.connect('selection-changed', () => this.syncSelection());
		this.treeView.connect('row-activated', () => {
			const name = this.selectedName();
			if (name) {
				this.actions.apply(name);
				this.statusLabel.setProperty('label', 'Applied "' + name + '"');
			}
		});
	}
	private selectedName(): string | null {
		const paths = this.treeView.getSelectedPaths();
		if (!paths.length) return null;
		const row = this.store.getRows()[paths[0][0]];
		return typeof row?.[0] === 'string' ? row[0] : null;
	}
	private syncSelection(): void {
		const has = this.selectedName() !== null;
		this.applyButton.setSensitive(has);
		this.deleteButton.setSensitive(has);
	}
	private exportCurrent(): void {
		const payload = JSON.stringify({ name: 'xfce4-panel-profile', savedAt: new Date().toISOString(), properties: this.currentConfig }, null, 2);
		const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
		const anchor = document.createElement('a');
		anchor.href = url;
		anchor.download = 'xfce4-panel-profile.json';
		anchor.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
		this.statusLabel.setProperty('label', 'Exported xfce4-panel-profile.json');
	}
	private importFromFile(): void {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = '.json,application/json';
		input.addEventListener('change', () => {
			const file = input.files?.[0];
			if (!file) return;
			void file.text().then(text => {
				try {
					const parsed = JSON.parse(text) as { name?: unknown; properties?: unknown };
					const properties = parsed && typeof parsed === 'object' && parsed.properties && typeof parsed.properties === 'object'
						? parsed.properties as Record<string, unknown>
						: (parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null);
					if (!properties) {
						this.statusLabel.setProperty('label', 'Invalid profile JSON');
						return;
					}
					const name = (typeof parsed.name === 'string' && parsed.name.trim()) || file.name.replace(/\.json$/i, '') || 'Imported';
					this.actions.importProfile(name, properties);
					this.statusLabel.setProperty('label', 'Imported "' + name + '"');
				} catch {
					this.statusLabel.setProperty('label', 'Failed to parse profile JSON');
				}
			});
		});
		input.click();
	}
	updateProfiles(payload: PanelProfilesPayload): void {
		this.currentConfig = payload.current ?? {};
		const selected = this.selectedName();
		this.store.clear();
		for (const entry of payload.profiles) {
			this.store.append([entry.name, entry.modified]);
		}
		if (selected) {
			const idx = payload.profiles.findIndex(entry => entry.name === selected);
			if (idx >= 0) this.treeView.selectPath([idx]);
		}
		this.syncSelection();
	}
}

// The objects of panel-preferences-dialog.glade by id
export class PreferencesGlade implements PreferencesBuilder {
	private readonly objects = new Map<string, PrefsObject>();
	readonly itemView: XfceItemListView;
	readonly dialog: GtkDialog & PrefsDialogWindow;
	readonly items: ItemListWidget;
	constructor(iconUrl: (icon: PreferencesIcon) => string, themeScope?: string) {
		const set = <T extends PrefsObject>(id: string, object: T): T => { this.objects.set(id, object); return object; };

		// XfceTitledDialog "dialog"
		const dialog = set('dialog', new GtkDialog({
			title: 'Panel Preferences',
			'icon-name': 'org.xfce.panel',
			'default-width': 430,
			'default-height': 480,
			'theme-scope': defaultThemeScope,
			visible: true,
		}) as GtkDialog & PrefsDialogWindow);
		this.dialog = dialog;
		dialog.getActionArea().element.style.padding = '6px 12px 12px 12px';
		const close = dialog.addButton('Close', RESPONSE_CLOSE);
		close.setProperty('image', new GtkImage({ 'icon-name': 'window-close-symbolic', 'pixel-size': 16, visible: true }));
		close.setProperty('always-show-image', true);
		const help = dialog.addButton('Help', RESPONSE_HELP);
		help.setProperty('image', new GtkImage({ 'icon-name': 'help-browser', 'pixel-size': 16, visible: true }));
		help.setProperty('always-show-image', true);
		dialog.getActionArea().setChildSecondary(help, true);
		dialog.setDefaultResponse(RESPONSE_CLOSE);

		// plug-child
		const plugChild = new GtkBox({ orientation: 'vertical', spacing: 12, 'border-width': 6, visible: true });
		Object.assign(plugChild.element.style, { minWidth: '0', minHeight: '0' });
		dialog.getContentArea().setProperty('spacing', 2);
		Object.assign(dialog.getContentArea().element.style, { minWidth: '0', minHeight: '0' });
		dialog.getContentArea().packStart(plugChild, true, true);

		// panel-profiles
		const profiles = set('panel-profiles', new GtkGrid({ 'row-spacing': 6, 'column-spacing': 12, visible: true }));
		const hbox7 = new GtkBox({ orientation: 'horizontal', spacing: 6, hexpand: true, visible: true });
		hbox7.packStart(new GtkLabel({ label: 'Profiles:', xalign: 0, visible: true }), false, true);
		profiles.attach(hbox7, 0, 0);
		profiles.attach(new GtkSeparator({ orientation: 'horizontal', hexpand: true, visible: true }), 0, 1, 2, 1);
		const panelSwitch = set('panel-switch', new GtkButton({
			label: 'Backup and restore',
			'tooltip-text': 'Switch between panel presets',
			'always-show-image': true,
			halign: 'end',
			visible: true,
		}));
		panelSwitch.setProperty('image', new GtkImage({ 'icon-name': 'package-x-generic', 'pixel-size': 16, visible: true }));
		profiles.attach(panelSwitch, 1, 0);
		plugChild.packStart(profiles, false, true);

		// hbox3: panel-combobox, panel-add, panel-remove
		const hbox3 = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true });
		const panelCombo = set('panel-combobox', new StoreCombo({ hexpand: true, visible: true }));
		set('panel-store', new ComboStore(panelCombo, 1));
		hbox3.packStart(panelCombo, true, true);
		const add = set('panel-add', new GtkButton({ 'tooltip-text': 'Add a new panel', 'always-show-image': true, visible: true }));
		add.setProperty('image', new GtkImage({ 'icon-name': 'list-add', 'pixel-size': 16, visible: true }));
		hbox3.packStart(add, false, true);
		const remove = set('panel-remove', new GtkButton({ 'tooltip-text': 'Remove the currently selected panel', 'always-show-image': true, sensitive: false, visible: true }));
		remove.setProperty('image', new GtkImage({ 'icon-name': 'list-remove', 'pixel-size': 16, visible: true }));
		hbox3.packStart(remove, false, true);
		plugChild.packStart(hbox3, false, true);

		// notebook
		const notebook = set('notebook', new GtkNotebook({ sensitive: false, hexpand: true, vexpand: true, visible: true }));
		Object.assign(notebook.element.style, { minWidth: '0', minHeight: '0' });
		plugChild.packStart(notebook, true, true);

		// Display tab
		const vbox2 = new GtkBox({ orientation: 'vertical', spacing: 18, 'border-width': 12, visible: true });
		Object.assign(vbox2.element.style, { minWidth: '0', minHeight: '0', overflowY: 'auto', overflowX: 'hidden' });
		const general = new GtkGrid({ 'row-spacing': 6, 'column-spacing': 12, visible: true });
		general.attach(header('General'), 0, 0, 2, 1);
		const combo = (id: string, values: string[], hexpand = false): StoreCombo => {
			const widget = set(id, new StoreCombo({ hexpand, visible: true }));
			const store = new ComboStore(widget, 0);
			values.forEach((value, i) => store.insertWithValues(i, [value]));
			return widget;
		};
		general.attach(label('M_ode:'), 0, 1);
		general.attach(combo('mode', ['Horizontal', 'Vertical', 'Deskbar'], true), 1, 1);
		general.attach(set('output-label', label('O_utput:')), 0, 2);
		const output = set('output-name', new StoreCombo({ hexpand: true, visible: true }));
		set('output-store', new ComboStore(output, 1));
		general.attach(output, 1, 2);
		const check = (id: string, text: string, row: number, extra: { visible?: boolean; noShowAll?: boolean } = {}): GtkCheckButton => {
			const widget = set(id, new GtkCheckButton({
				label: text.replace('_', ''),
				'margin-start': 12,
				visible: extra.visible ?? true,
				'no-show-all': extra.noShowAll ?? false,
			}));
			general.attach(widget, 0, row, 2, 1);
			return widget;
		};
		check('span-monitors', 'Span mo_nitors', 3);
		check('position-locked', '_Lock panel', 4);
		const autohideBox = new GtkBox({ orientation: 'horizontal', spacing: 12, 'margin-start': 12, visible: true });
		autohideBox.packStart(new GtkLabel({ label: 'Automatically hide the panel:', xalign: 0, hexpand: true, ellipsize: 'end', visible: true }), true, true);
		autohideBox.packStart(combo('autohide-behavior', ['Never', 'Intelligently', 'Always']), false, true);
		general.attach(autohideBox, 0, 5, 2, 1);
		check('enable-struts', '_Reserve space on screen edges for the panel', 6);
		check('keep-below', '_Keep panel below windows', 7, { visible: false, noShowAll: true });
		vbox2.packStart(general, false, true);

		const measurements = new GtkGrid({ 'row-spacing': 6, 'column-spacing': 12, visible: true });
		measurements.attach(header('Measurements'), 0, 0, 2, 1);
		measurements.attach(label('Row _size (pixels):'), 0, 1);
		measurements.attach(set('size', new GtkSpinButton({ lower: 16, upper: 128, step: 1, value: 16, numeric: true, halign: 'end', hexpand: true, visible: true })), 1, 1);
		measurements.attach(label('Num_ber of rows:'), 0, 2);
		measurements.attach(set('nrows', new GtkSpinButton({ lower: 1, upper: 6, step: 1, value: 1, numeric: true, halign: 'end', hexpand: true, visible: true })), 1, 2);
		measurements.attach(label('Border width (pixels):'), 0, 3);
		measurements.attach(set('border-width', new GtkSpinButton({ lower: 0, upper: 128, step: 1, value: 0, numeric: true, halign: 'end', hexpand: true, visible: true })), 1, 3);
		measurements.attach(label('L_ength (pixels):'), 0, 4);
		const length = set('length', new GtkAdjustment({ lower: 1, upper: 1, value: 1, 'step-increment': 1, 'page-increment': 100 }));
		const lengthScale = new GtkScale({ min: 1, max: 1, step: 1, value: 1, digits: 0, 'value-pos': 'right', hexpand: true, visible: true });
		length.connect('notify::upper', () => lengthScale.setProperty('max', length.getProperty('upper')));
		length.connect('value-changed', () => lengthScale.setValue(length.getValue()));
		lengthScale.connect('value-changed', () => length.setValue(lengthScale.getValue()));
		measurements.attach(lengthScale, 1, 4);
		const lengthAdjust = set('length-adjust', new GtkCheckButton({ label: 'Automatically increase the length', 'margin-start': 12, visible: true }));
		measurements.attach(lengthAdjust, 0, 5, 2, 1);
		vbox2.packStart(measurements, false, true);
		notebook.appendPage(vbox2, 'Display');

		// Appearance tab
		const vbox7 = new GtkBox({ orientation: 'vertical', spacing: 18, 'border-width': 12, visible: true });
		Object.assign(vbox7.element.style, { minWidth: '0', minHeight: '0', overflowY: 'auto', overflowX: 'hidden' });
		const generalGrid = new GtkGrid({ 'row-spacing': 6, 'column-spacing': 12, visible: true });
		generalGrid.attach(header('General'), 0, 0, 2, 1);
		generalGrid.attach(label('Dark mode', { hexpand: true }), 0, 1);
		generalGrid.attach(set('dark-mode', new GtkSwitch({ halign: 'end', visible: true })), 1, 1);
		vbox7.packStart(generalGrid, false, true);

		const background = new GtkGrid({ 'row-spacing': 6, 'column-spacing': 12, visible: true });
		background.attach(header('Background'), 0, 0, 2, 1);
		background.attach(label('_Style:'), 0, 1);
		background.attach(combo('background-style', ['None (use system style)', 'Solid color', 'Background image'], true), 1, 1);
		background.attach(set('background-rgba-label', label('C_olor:', { visible: false, noShowAll: true })), 0, 2);
		background.attach(set('background-rgba', new RgbaButton({ title: 'Pick a Panel Color', halign: 'end', hexpand: true, visible: false, 'no-show-all': true })), 1, 2);
		background.attach(set('background-image-label', label('_File:', { visible: false, noShowAll: true })), 0, 3);
		background.attach(set('background-image', new UriChooserButton({ title: 'Select A Background Image', hexpand: true, visible: false, 'no-show-all': true })), 1, 3);
		vbox7.packStart(background, false, true);

		const icons = new GtkGrid({ 'row-spacing': 6, 'column-spacing': 12, visible: true });
		icons.attach(header('Icons'), 0, 0, 2, 1);
		icons.attach(label('Adjust size au_tomatically', { hexpand: true }), 0, 1);
		icons.attach(set('icon-size-switch', new StateSwitch({ halign: 'end', visible: true })), 1, 1);
		const revealer = set('icon-size-revealer', new GtkRevealer({ visible: true }));
		const revealBox = new GtkBox({ orientation: 'horizontal', spacing: 12, 'margin-start': 12, visible: true });
		revealBox.packStart(label('Fixed icon _size (pixels):', { indent: false, hexpand: true }), true, true);
		// the glade "icon-size" GtkAdjustment (upper 100), which the panel's
		// icon-size property binds and the spin button shows
		const iconSize = set('icon-size', new GtkAdjustment({ lower: 0, upper: 100, value: 0, 'step-increment': 1, 'page-increment': 10 }));
		revealBox.packStart(set('icon-size-spinbutton', new GtkSpinButton({ adjustment: iconSize, numeric: true, visible: true })), false, true);
		revealer.add(revealBox);
		icons.attach(revealer, 0, 2, 2, 1);
		vbox7.packStart(icons, false, true);

		const opacityBox = new GtkBox({ orientation: 'vertical', spacing: 6, visible: true });
		opacityBox.packStart(header('Opacity'), false, true);
		const info = set('composited-info', new GtkRevealer({ 'reveal-child': true, visible: false, 'no-show-all': true }));
		const infoBar = new GtkInfoBar({ visible: true });
		const xfwm4 = set('xfwm4-settings', new GtkButton({ label: 'Configure...', visible: false, 'no-show-all': true }));
		infoBar.getActionArea().add(xfwm4);
		infoBar.getContentArea().packStart(new GtkImage({ 'icon-name': 'dialog-information-symbolic', 'pixel-size': 16, visible: true }), false, true);
		infoBar.getContentArea().packStart(new GtkLabel({ label: '<b>Compositing is currently disabled</b>\nEnable compositing in the window manager for opacity settings in the panel.', 'use-markup': true, wrap: true, visible: true }), true, true);
		info.add(infoBar);
		opacityBox.packStart(info, false, true);
		const composited = set('composited', new GtkGrid({ 'row-spacing': 6, 'column-spacing': 12, 'margin-start': 12, visible: true }));
		composited.attach(label('_Enter:', { indent: false }), 0, 0);
		composited.attach(set('enter-opacity', new GtkScale({ min: 0, max: 100, step: 1, value: 100, digits: 0, 'value-pos': 'right', hexpand: true, visible: true })), 1, 0);
		composited.attach(label('_Leave:', { indent: false }), 0, 1);
		composited.attach(set('leave-opacity', new GtkScale({ min: 0, max: 100, step: 1, value: 100, digits: 0, 'value-pos': 'right', hexpand: true, visible: true })), 1, 1);
		opacityBox.packStart(composited, false, true);
		vbox7.packStart(opacityBox, false, true);
		notebook.appendPage(vbox7, 'Appearance');

		// Items tab
		const hbox4 = new GtkBox({ orientation: 'horizontal', spacing: 6, 'border-width': 12, hexpand: true, vexpand: true, visible: true });
		this.items = new ItemListWidget(iconUrl, defaultThemeScope);
		this.items.setProperty('hexpand', true);
		this.items.setProperty('vexpand', true);
		hbox4.packStart(this.items, true, true);
		notebook.appendPage(hbox4, 'Items');
		this.itemView = this.items.view;
	}
	getObject<T extends PrefsObject>(id: string): T | undefined {
		return this.objects.get(id) as T | undefined;
	}
}

// PanelWindow as the dialog sees it: the panel-N xfconf properties under
// their GObject names, written back through the worker
export class PanelWindowProxy extends GObject implements PreferencesWindow {
	private items: PreferencesItem[] = [];
	constructor(readonly id: number, private readonly write: (key: string, value: PanelConfigValue) => void) {
		super();
	}
	getLocked(): boolean { return false; }
	getItems(): readonly PreferencesItem[] { return this.items; }
	// a write from a binding: keep the value like g_object_set does, then
	// let panel_application_xfconf_window_bindings store it
	override setProperty(name: string, value: unknown): void {
		const before = this.getProperty(name);
		if (sameValue(before, value)) return;
		super.setProperty(name, value);
		const xfconf = toXfconf(name, value);
		if (xfconf !== undefined) this.write(name, xfconf);
	}
	update(panel: ConfiguredPanel, darkMode: boolean, lengthMax: number, items: PreferencesItem[]): void {
		const properties = panelWindowProperties(panel.properties, darkMode, lengthMax);
		this.freezeNotify();
		try {
			for (const [name, value] of Object.entries(properties)) {
				if (!sameValue(this.getProperty(name), value)) super.setProperty(name, value);
			}
		} finally {
			this.thawNotify();
		}
		if (JSON.stringify(items) !== JSON.stringify(this.items)) {
			this.items = items;
			this.emit('items-changed');
		}
	}
}

function sameValue(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (a && b && typeof a === 'object' && typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
	return false;
}

// panel-window.c and panel-base-window.c property defaults
export function panelWindowProperties(props: Record<string, PanelConfigValue>, darkMode: boolean, lengthMax: number): Record<string, unknown> {
	const number = (key: string, fallback: number) => typeof props[key] === 'number' ? Number(props[key]) : fallback;
	const bool = (key: string, fallback: boolean) => typeof props[key] === 'boolean' ? props[key] as boolean : fallback;
	const rgba = props['background-rgba'];
	return {
		mode: number('mode', 0),
		'span-monitors': bool('span-monitors', false),
		'position-locked': bool('position-locked', false),
		'autohide-behavior': number('autohide-behavior', 0),
		'enable-struts': bool('enable-struts', true),
		'keep-below': bool('keep-below', false),
		size: number('size', 48),
		nrows: number('nrows', 1),
		length: number('length', 10),
		'length-adjust': bool('length-adjust', true),
		'enter-opacity': number('enter-opacity', 100),
		'leave-opacity': number('leave-opacity', 100),
		// gdk_broadway_screen_is_composited returns TRUE
		composited: true,
		'background-style': number('background-style', 0),
		'background-rgba': Array.isArray(rgba) && rgba.length === 4 && rgba.every(v => typeof v === 'number')
			? { red: rgba[0], green: rgba[1], blue: rgba[2], alpha: rgba[3] } as GdkRGBA : null,
		'background-image': typeof props['background-image'] === 'string' ? props['background-image'] : null,
		'icon-size': number('icon-size', 0),
		'dark-mode': darkMode,
		'border-width': number('border-width', 0),
		'output-name': typeof props['output-name'] === 'string' ? props['output-name'] : null,
		'length-max': lengthMax,
	};
}

// the xfconf value of a PanelWindow property set by a binding
function toXfconf(name: string, value: unknown): PanelConfigValue | undefined {
	if (name === 'composited' || name === 'length-max') return undefined;
	if (name === 'background-rgba') {
		const color = value as GdkRGBA | null;
		return color ? [color.red, color.green, color.blue, color.alpha] : undefined;
	}
	if (name === 'background-image' || name === 'output-name') return typeof value === 'string' ? value : '';
	if (typeof value === 'number') return name === 'length' ? value : Math.round(value);
	if (typeof value === 'boolean' || typeof value === 'string') return value;
	return undefined;
}

// panel_window_screen_layout_changed: length-max is the monitor width for a
// horizontal panel and its height otherwise
export function panelLengthMax(panel: ConfiguredPanel, monitors: readonly MonitorInfo[]): number {
	const output = panel.properties['output-name'];
	const monitor = monitors.find(m => m.id === output) ?? monitors.find(m => m.primary) ?? monitors[0];
	if (!monitor) return 1;
	return Number(panel.properties.mode ?? 0) === 0 ? monitor.width : monitor.height;
}

export interface DialogsHostOptions {
	send(type: string, payload: unknown): void;
	mountTransient?(dialog: GtkDialog): () => void;
	openProperties(pluginId: number): void;
	windowsBlocked(blocked: boolean): void;
	windowSelect(id: number | null): void;
	themeScope?: string;
}

// The PanelApplication side of both dialogs, plus xfce_dialog_confirm and
// the color and file choosers that vgtk leaves to its owner
export class PanelDialogsHost {
	private config: PanelConfiguration = { panels: [], darkMode: false };
	private monitorList: MonitorInfo[] = [];
	private readonly windows = new Map<number, PanelWindowProxy>();
	private data: PanelDialogData = { modules: [], launchers: {}, iconUrls: {}, programs: {}, forceAllExternal: false };
	private readonly factory = new DesktopItemDialogFactory();
	private pendingNewWindow?: number;
	private glade?: PreferencesGlade;
	private itemView?: PanelItemDialogView;
	private backgroundDialog?: GtkFileChooserDialog;
	private profilesDialog?: PanelProfilesDialog;
	private readonly dialogs = new Set<GtkDialog>();
	private pendingRemovals: { panel: number; ids: number[] } | undefined;
	readonly preferencesApplication: PreferencesApplication;
	readonly itemApplication: ItemDialogApplication;
	constructor(private readonly options: DialogsHostOptions) {
		const host = this;
		this.preferencesApplication = {
			getWindows: () => this.config.panels.map(panel => this.window(panel.id)),
			getWindow: id => this.config.panels.some(panel => panel.id === id) ? this.window(id) : undefined,
			getLocked: () => false,
			windowSelect: window => options.windowSelect(window ? window.id : null),
			windowsBlocked: blocked => options.windowsBlocked(blocked),
			takeDialog: () => {},
			newWindow: () => options.send('panel-action', { id: 0, event: 'add-panel' }),
			removeWindow: window => options.send('panel-action', { id: window.id, event: 'remove-panel' }),
			reorderChild: (window, uniqueId, destIndex) => {
				const ids = window.getItems().map(item => item.uniqueId).filter(id => id !== uniqueId);
				ids.splice(destIndex, 0, uniqueId);
				options.send('panel-action', { id: window.id, event: 'reorder-items', value: ids });
			},
			// the store removes items one by one; the worker gets them as one
			// write so its reads of plugin-ids cannot race
			providerRemove: (window, uniqueId) => {
				if (!this.pendingRemovals) {
					this.pendingRemovals = { panel: window.id, ids: [] };
					queueMicrotask(() => {
						const pending = this.pendingRemovals;
						this.pendingRemovals = undefined;
						if (pending) options.send('panel-action', { id: pending.panel, event: 'remove-items', value: pending.ids });
					});
				}
				this.pendingRemovals.ids.push(uniqueId);
			},
			showConfigure: uniqueId => options.openProperties(uniqueId),
			// no internal plugin calls xfce_panel_plugin_menu_show_about
			showAbout: () => {},
			itemDialogShow: window => host.showItems(window ? window.id : null),
			itemDialogVisible: () => panelItemDialogVisible(),
			kioskWarning: () => false,
			nMonitors: () => this.monitorList.length,
			monitors: () => this.monitorList.map(monitor => ({ connector: monitor.id })),
			confirm: (stockId, confirmLabel, secondary, primary, done) => this.confirm(stockId, confirmLabel, secondary, primary, done),
			showHelp: page => options.send('panel-action', { id: 0, event: 'help', value: page }),
			findProgramInPath: program => program === 'xfce4-panel-profiles' || this.data.programs[program] === true,
			spawnCommandLineAsync: command => {
				if (command === 'xfce4-panel-profiles' && !this.data.programs['xfce4-panel-profiles']) {
					this.showProfilesDialog();
					return;
				}
				options.send('panel-action', { id: 0, event: 'spawn', value: command });
			},
			launchCommandLine: command => options.send('panel-action', { id: 0, event: 'spawn', value: command }),
			forceAllExternal: () => this.data.forceAllExternal,
		};
		this.itemApplication = {
			takeDialog: () => {},
			windowsBlocked: blocked => options.windowsBlocked(blocked),
			windowSelect: window => options.windowSelect(window ? window.id : null),
			addNewItem: (window, name) => {
				if (window) options.send('panel-action', { id: window.id, event: 'add-item', value: name });
				else options.send('panel-action', { id: 0, event: 'add-new-item', value: name });
			},
			showHelp: page => options.send('panel-action', { id: 0, event: 'help', value: page }),
			kioskWarning: () => false,
			preferencesDialogVisible: () => panelPreferencesDialogVisible(),
			providerAskRemove: uniqueId => {
				const panel = this.config.panels.find(p => p.plugins.some(plugin => plugin.id === uniqueId));
				const plugin = panel?.plugins.find(p => p.id === uniqueId);
				if (!panel || !plugin) return;
				const title = this.moduleDisplayName(plugin.name);
				this.confirm('list-remove', 'Remove', 'If you remove the item from the panel, it is permanently lost.',
					'Are you sure that you want to remove "' + title + '"?', ok => {
						if (ok) options.send('panel-action', { id: panel.id, event: 'remove-items', value: [uniqueId] });
					});
			},
		};
	}
	private window(id: number): PanelWindowProxy {
		let window = this.windows.get(id);
		if (!window) {
			window = new PanelWindowProxy(id, (key, value) => this.options.send('panel-property', { id, key, value }));
			this.windows.set(id, window);
			this.updateWindow(window);
		}
		return window;
	}
	private moduleDisplayName(name: string | null): string {
		const module = this.data.modules.find(m => m.name === name);
		return module?.displayName ?? pluginTitles[name ?? ''] ?? name ?? '';
	}
	private items(panel: ConfiguredPanel): PreferencesItem[] {
		return panel.plugins.map(plugin => {
			const module = this.data.modules.find(m => m.name === plugin.name);
			return {
				uniqueId: plugin.id,
				name: plugin.name ?? '',
				moduleDisplayName: module?.displayName ?? pluginTitles[plugin.name ?? ''] ?? plugin.name,
				moduleIconName: module?.iconName ?? (plugin.name ? 'org.xfce.panel.' + plugin.name : null),
				launcher: this.data.launchers[plugin.id],
				external: false,
				pid: 0,
				showConfigure: true,
				showAbout: false,
			};
		});
	}
	private updateWindow(window: PanelWindowProxy): void {
		const panel = this.config.panels.find(p => p.id === window.id);
		if (panel) window.update(panel, this.config.darkMode, panelLengthMax(panel, this.monitorList), this.items(panel));
	}
	iconUrl(icon: PreferencesIcon, size = 24): string {
		if ('file' in icon) return '';
		return icon.themed ? this.data.iconUrls[icon.themed]?.[size] ?? '' : '';
	}
	// a new panel snapshot: update every proxy, rebuild the selector when
	// panels came or went, and finish a pending panel_preferences_dialog_panel_add
	update(config: PanelConfiguration, monitors: MonitorInfo[]): void {
		const before = this.config.panels.map(panel => panel.id).join(',');
		const monitorsBefore = this.monitorList.length;
		this.config = config;
		this.monitorList = monitors;
		for (const [id, window] of this.windows) {
			if (config.panels.some(panel => panel.id === id)) this.updateWindow(window);
			else this.windows.delete(id);
		}
		const counts = new Map<string, number>();
		for (const plugin of config.panels.flatMap(panel => panel.plugins)) if (plugin.name) counts.set(plugin.name, (counts.get(plugin.name) ?? 0) + 1);
		this.factory.setUseCounts(counts);
		const dialog = panelPreferencesDialogSingleton();
		if (dialog && !dialog.isFinalized()) {
			const after = config.panels.map(panel => panel.id).join(',');
			if (this.pendingNewWindow !== undefined && config.panels.some(panel => panel.id === this.pendingNewWindow)) {
				const id = this.pendingNewWindow;
				this.pendingNewWindow = undefined;
				dialog.panelAddFinished(id);
			} else if (before !== after) {
				dialog.panelComboboxRebuild(dialog.active?.id ?? config.panels[0]?.id ?? -1);
			} else if (monitorsBefore !== monitors.length) {
				dialog.monitorsChanged();
			}
		}
		if (panelPreferencesDialogVisible() || panelItemDialogVisible()) this.options.send('dialog-data', { id: 0 });
	}
	receiveData(data: PanelDialogData): void {
		this.data = data;
		this.factory.setModules(data.modules);
		for (const window of this.windows.values()) this.updateWindow(window);
		this.glade?.items.refreshIcons();
		const items = panelItemDialogSingleton();
		if (items && !items.isFinalized()) {
			items.populateStore();
			items.widgets.refilter();
			items.selectionChanged();
		}
		// panel_preferences_dialog_init checks the programs before the first
		// worker answer can arrive; apply the same checks once it has
		if (this.glade) {
			const programs = this.preferencesApplication.findProgramInPath;
			this.glade.getObject<GtkGrid>('panel-profiles')?.setVisible(programs('xfpanel-switch') || programs('xfce4-panel-profiles'));
			this.glade.getObject<GtkButton>('xfwm4-settings')?.setVisible(programs('xfwm4-tweaks-settings'));
		}
	}
	// the worker answers "add-panel" with the new id
	newWindowCreated(id: number): void {
		this.pendingNewWindow = id;
		if (this.config.panels.some(panel => panel.id === id)) this.update(this.config, this.monitorList);
	}
	private present(dialog: GtkDialog): void {
		if (!this.options.mountTransient) { dialog.destroy(); return; }
		// Panel settings dialogs follow the active system GTK theme rather than
		// inheriting the panel process's dark-mode override.
		if (dialog.getProperty('theme-scope') === undefined) dialog.setProperty('theme-scope', defaultThemeScope);
		const unmount = this.options.mountTransient(dialog);
		this.dialogs.add(dialog);
		dialog.connect('destroy', () => { this.dialogs.delete(dialog); unmount(); });
		dialog.present();
	}
	// panel_preferences_dialog_show (window may be null)
	showPreferences(id: number | null): void {
		this.options.send('dialog-data', { id: 0 });
		const window = id === null ? null : this.preferencesApplication.getWindow(id) ?? null;
		const existing = panelPreferencesDialogSingleton();
		panelPreferencesDialogShow(window, this.preferencesApplication, () => {
			const glade = new PreferencesGlade(icon => this.iconUrl(icon), this.options.themeScope);
			this.glade = glade;
			glade.dialog.connect('destroy', () => {
				if (this.glade === glade) this.glade = undefined;
				panelPreferencesDialogSingleton()?.finalize();
			});
			const background = glade.getObject<UriChooserButton>('background-image')!;
			background.connect('choose-file', () => this.chooseBackground(background));
			const color = glade.getObject<GtkColorButton>('background-rgba')!;
			// gtk_color_button_clicked: the GtkColorChooserDialog as a transient
			color.connect('choose-color', () => color.openDialog(dialog => this.present(dialog)));
			return glade;
		});
		if (!existing && this.glade) this.present(this.glade.dialog);
	}
	// panel_preferences_dialog_show_from_id (D-Bus)
	showPreferencesFromId(id: number): void {
		const existing = panelPreferencesDialogSingleton();
		if (existing) { panelPreferencesDialogShowFromId(id, this.preferencesApplication, () => this.glade!); return; }
		this.showPreferences(this.preferencesApplication.getWindow(id) ? id : null);
	}
	// panel_item_dialog_show (window may be null)
	showItems(id: number | null): void {
		this.options.send('dialog-data', { id: 0 });
		const window = id === null ? null : this.config.panels.some(panel => panel.id === id) ? { id } : null;
		const existing = panelItemDialogSingleton();
		panelItemDialogShow(window, this.itemApplication, this.factory, dialog => {
			const view = new PanelItemDialogView(dialog, name => this.iconUrl({ themed: name }, 32));
			this.itemView = view;
			view.dialog.connect('destroy', () => { if (this.itemView === view) this.itemView = undefined; dialog.finalize(); });
			return view;
		});
		if (!existing && this.itemView) this.present(this.itemView.dialog);
	}
	// panel_tic_tac_toe_show
	showTicTacToe(): void {
		this.present(panelTicTacToeShow());
	}
	// xfce_dialog_confirm: question icon, Cancel and the confirm button
	confirm(stockId: string, confirmLabel: string, secondary: string, primary: string, done: (confirmed: boolean) => void): void {
		const dialog = new GtkMessageDialog({ title: '', 'message-type': 'question', text: primary, 'secondary-text': secondary, modal: true, visible: true });
		dialog.addButton('Cancel', -9);
		const yes = dialog.addButton(confirmLabel.replace('_', ''), -8);
		yes.setProperty('image', new GtkImage({ 'icon-name': stockId, 'pixel-size': 16, visible: true }));
		dialog.setDefaultResponse(-8);
		let answered = false;
		dialog.connect('response', (_sender, response: number) => {
			if (answered) return;
			answered = true;
			dialog.destroy();
			done(response === -8);
		});
		this.present(dialog);
	}
	// GtkFileChooserButton dialog for "background-image"; the listing
	// comes from the worker (panel-file-list)
	private chooseBackground(button: UriChooserButton): void {
		this.backgroundDialog?.destroy();
		const panel = panelPreferencesDialogSingleton()?.active?.id ?? this.config.panels[0]?.id ?? 0;
		const dialog = new GtkFileChooserDialog({ title: 'Select A Background Image', visible: true });
		this.backgroundDialog = dialog;
		dialog.connect('destroy', () => { if (this.backgroundDialog === dialog) this.backgroundDialog = undefined; });
		dialog.connect('folder-requested', (_sender, path: string, generation: number) => this.options.send('panel-file-list', { id: panel, path, generation }));
		dialog.connect('response', (_sender, response: number) => {
			const value = dialog.getFilename();
			if (response === -3 && value) button.chooseFile(value);
			dialog.destroy();
		});
		this.present(dialog);
		const initial = button.getFilename() ?? '/';
		dialog.requestFolder(initial.slice(0, initial.lastIndexOf('/')) || '/');
	}
	fileList(path: string, entries: import('../../vgtk/platform/choosers.ts').GuestFileEntry[], generation: number): void {
		this.backgroundDialog?.setDirectory(path, entries, generation);
	}
	showProfilesDialog(): void {
		if (this.profilesDialog) {
			this.profilesDialog.present();
			this.options.send('panel-profiles', { id: 0, action: 'list' });
			return;
		}
		const dialog = new PanelProfilesDialog({
			save: name => this.options.send('panel-profiles', { id: 0, action: 'save', name }),
			apply: name => this.options.send('panel-profiles', { id: 0, action: 'apply', name }),
			importProfile: (name, properties) => this.options.send('panel-profiles', { id: 0, action: 'import', name, properties }),
			remove: name => this.options.send('panel-profiles', { id: 0, action: 'delete', name }),
			reset: () => this.options.send('panel-profiles', { id: 0, action: 'reset' }),
		});
		this.profilesDialog = dialog;
		dialog.connect('destroy', () => { if (this.profilesDialog === dialog) this.profilesDialog = undefined; });
		this.present(dialog);
		this.options.send('panel-profiles', { id: 0, action: 'list' });
	}
	receiveProfiles(payload: PanelProfilesPayload): void {
		this.profilesDialog?.updateProfiles(payload);
	}
	dispose(): void {
		for (const dialog of [...this.dialogs]) dialog.destroy();
		this.backgroundDialog?.destroy();
		this.profilesDialog?.destroy();
		panelPreferencesDialogSingleton()?.finalize();
		panelItemDialogSingleton()?.finalize();
	}
}

export { PanelPreferencesDialog };
