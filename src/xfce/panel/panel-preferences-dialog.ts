// xfce4-panel e801d6e2, panel/panel-preferences-dialog.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later.
//
// The dialog logic is DOM free: gtk_builder_get_object is a PreferencesBuilder
// keyed by the glade ids, PanelWindow is a PreferencesWindow proxy of the
// panel-N xfconf properties, and the PanelApplication calls go through
// PreferencesApplication. The view builds the glade tree with vgtk widgets.
// The XfceItemListStore and XfceItemListView logic from libxfce4ui 4.21.9
// that the dialog drives is translated here as well, since vgtk lacks it.
// ENABLE_X11 (socket plug) and gtk-layer-shell are not compiled into the
// Broadway wasm panel, so those paths are excluded, not translated.

// common/panel-private.h: PLUGINS_PROPERTY_BASE and PANEL_PLUGIN_RELATIVE_PATH.
export const PLUGINS_PROPERTY_BASE = '/plugins/plugin-%d';
export const PANEL_PLUGIN_RELATIVE_PATH = 'xfce4/panel';

// panel-preferences-dialog.glade action widgets: button-close 0, button-help 1.
export const RESPONSE_CLOSE = 0;
export const RESPONSE_HELP = 1;

// the GObject subset that gtk_builder_get_object results are used through
export interface PrefsObject {
	getProperty<T>(name: string): T;
	setProperty(name: string, value: unknown): void;
	connect(name: string, callback: (sender: any, ...args: any[]) => unknown): number;
	disconnect(id: number): void;
}

export interface PrefsWidget extends PrefsObject {
	setSensitive(sensitive: boolean): void;
	setVisible(visible: boolean): void;
}

// GtkListStore rows are value arrays; the iter is the row index.
export interface PrefsListStore extends PrefsObject {
	clear(): void;
	insertWithValues(position: number, values: unknown[]): number;
	get(index: number, column: number): unknown;
	getNRows(): number;
}

// GtkComboBox over a PrefsListStore: the active iter is a row index or -1.
export interface PrefsComboBox extends PrefsWidget {
	getActive(): number;
	setActive(index: number): void;
}

export interface PrefsSpinButton extends PrefsWidget {
	getValue(): number;
	getValueAsInt(): number;
	setValue(value: number): void;
}

export interface PrefsSwitch extends PrefsWidget {
	getState(): boolean;
	setState(state: boolean): void;
}

export interface PrefsRevealer extends PrefsWidget {
	setRevealChild(reveal: boolean): void;
}

export interface PrefsColorChooser extends PrefsWidget {
	setUseAlpha(useAlpha: boolean): void;
}

export interface PrefsFileChooser extends PrefsWidget {
	getUri(): string | null | undefined;
	setUri(uri: string): void;
}

export interface PrefsAdjustment extends PrefsObject {
	getValue(): number;
	setValue(value: number): void;
}

export interface PrefsDialogWindow extends PrefsWidget {
	present(): void;
	destroy(): void;
}

export interface PreferencesBuilder {
	getObject<T extends PrefsObject = PrefsWidget>(id: string): T | undefined;
	readonly itemView: XfceItemListView;
}

// PanelWindow, as far as this dialog reads and writes it. Properties use the
// GObject names (mode, length, background-rgba, length-max, composited...),
// "notify::<name>" fires when the panel's configuration changes and
// "items-changed" stands for the itembar's "changed" signal.
export interface PreferencesWindow extends PrefsObject {
	readonly id: number;
	getLocked(): boolean;
	// gtk_container_get_children (itembar), in order
	getItems(): readonly PreferencesItem[];
}

// GIcon: a themed icon name or an absolute file (g_file_icon_new)
export type PreferencesIcon = { themed: string | null } | { file: string };

// One XfcePanelPluginProvider in the itembar, with the PanelModule data the
// item list needs. Launcher data is get_launcher_data's result, read by the
// worker because it needs file I/O (see readLauncherData).
export interface PreferencesItem {
	uniqueId: number;
	name: string;
	moduleDisplayName: string | null;
	moduleIconName: string | null;
	launcher?: { displayName: string; icon: PreferencesIcon };
	external: boolean;
	pid: number;
	showConfigure: boolean;
	showAbout: boolean;
}

export interface OutputMonitor {
	connector: string | null;
}

export interface PreferencesApplication {
	getWindows(): readonly PreferencesWindow[];
	getWindow(id: number): PreferencesWindow | undefined;
	getLocked(): boolean;
	windowSelect(window: PreferencesWindow | null): void;
	windowsBlocked(blocked: boolean): void;
	takeDialog(window: PrefsDialogWindow): void;
	// panel_application_new_window: the worker writes the new panel; the
	// view calls panelAddFinished with the new id once the snapshot has it
	newWindow(): void;
	removeWindow(window: PreferencesWindow): void;
	// panel_itembar_reorder_child followed by save_window (SAVE_PLUGIN_IDS)
	reorderChild(window: PreferencesWindow, uniqueId: number, destIndex: number): void;
	// xfce_panel_plugin_provider_emit_signal (PROVIDER_SIGNAL_REMOVE_PLUGIN)
	providerRemove(window: PreferencesWindow, uniqueId: number): void;
	showConfigure(uniqueId: number): void;
	showAbout(uniqueId: number): void;
	itemDialogShow(window: PreferencesWindow | null): void;
	itemDialogVisible(): boolean;
	kioskWarning(): boolean;
	nMonitors(): number;
	monitors(): readonly OutputMonitor[];
	// xfce_dialog_confirm, asynchronous in the browser
	confirm(stockId: string, confirmLabel: string, secondary: string, primary: string, done: (confirmed: boolean) => void): void;
	showHelp(page: string): void;
	findProgramInPath(program: string): boolean;
	spawnCommandLineAsync(commandLine: string): void;
	launchCommandLine(commandLine: string, name: string): void;
	forceAllExternal(): boolean;
}

export const printf = (format: string, ...args: (string | number)[]): string => {
	let i = 0;
	return format.replace(/%[ds]/g, () => String(args[i++]));
};

// gtk_layer_is_supported () is FALSE: the wasm panel has no gtk-layer-shell
const gtkLayerIsSupported = (): boolean => false;
// WINDOWING_IS_X11 () is FALSE on Broadway
const WINDOWING_IS_X11 = false;

// GLib gbinding.c subset: SYNC_CREATE, BIDIRECTIONAL and INVERT_BOOLEAN with
// optional transforms. is_frozen stops the reverse notify while a value is
// being transferred, so a binding never writes back the value it received.
export const G_BINDING_DEFAULT = 0;
export const G_BINDING_BIDIRECTIONAL = 1 << 0;
export const G_BINDING_SYNC_CREATE = 1 << 1;
export const G_BINDING_INVERT_BOOLEAN = 1 << 2;

type Transform = (value: unknown) => { ok: boolean; value?: unknown };

export class GBinding {
	private frozen = false;
	private sourceId = 0;
	private targetId = 0;
	constructor(
		readonly source: PrefsObject, readonly sourceProperty: string,
		readonly target: PrefsObject, readonly targetProperty: string,
		readonly flags: number, private readonly transformTo?: Transform, private readonly transformFrom?: Transform,
	) {
		this.sourceId = source.connect('notify::' + sourceProperty, () => this.onSourceNotify());
		if (flags & G_BINDING_BIDIRECTIONAL) this.targetId = target.connect('notify::' + targetProperty, () => this.onTargetNotify());
		if (flags & G_BINDING_SYNC_CREATE) this.onSourceNotify();
	}
	private transfer(from: PrefsObject, fromProperty: string, to: PrefsObject, toProperty: string, transform?: Transform): void {
		if (this.frozen) return;
		let value: unknown = from.getProperty(fromProperty);
		if (this.flags & G_BINDING_INVERT_BOOLEAN) value = !value;
		if (transform) {
			const result = transform(value);
			if (!result.ok) return;
			value = result.value;
		}
		this.frozen = true;
		try {
			to.setProperty(toProperty, value);
		} finally {
			this.frozen = false;
		}
	}
	private onSourceNotify(): void {
		this.transfer(this.source, this.sourceProperty, this.target, this.targetProperty, this.transformTo);
	}
	private onTargetNotify(): void {
		this.transfer(this.target, this.targetProperty, this.source, this.sourceProperty, this.transformFrom);
	}
	unbind(): void {
		if (this.sourceId) this.source.disconnect(this.sourceId);
		if (this.targetId) this.target.disconnect(this.targetId);
		this.sourceId = this.targetId = 0;
	}
}

// libxfce4ui xfce-item-list-model.h columns and flags
export const XFCE_ITEM_LIST_MODEL_COLUMN_ACTIVE = 0;
export const XFCE_ITEM_LIST_MODEL_COLUMN_ACTIVABLE = 1;
export const XFCE_ITEM_LIST_MODEL_COLUMN_ICON = 2;
export const XFCE_ITEM_LIST_MODEL_COLUMN_NAME = 3;
export const XFCE_ITEM_LIST_MODEL_COLUMN_TOOLTIP = 4;
export const XFCE_ITEM_LIST_MODEL_COLUMN_EDITABLE = 5;
export const XFCE_ITEM_LIST_MODEL_COLUMN_REMOVABLE = 6;
export const XFCE_ITEM_LIST_MODEL_COLUMN_USER = 7;
export const XFCE_ITEM_LIST_MODEL_NONE = 0;
export const XFCE_ITEM_LIST_MODEL_REORDERABLE = 1 << 0;
export const XFCE_ITEM_LIST_MODEL_ADDABLE = 1 << 1;
export const XFCE_ITEM_LIST_MODEL_REMOVABLE = 1 << 2;
export const XFCE_ITEM_LIST_MODEL_EDITABLE = 1 << 3;
export const XFCE_ITEM_LIST_MODEL_RESETTABLE = 1 << 4;

export const ITEM_COLUMN_PROVIDER = XFCE_ITEM_LIST_MODEL_COLUMN_USER;
export const ITEM_COLUMN_ABOUT = XFCE_ITEM_LIST_MODEL_COLUMN_USER + 1;
export const N_ITEM_COLUMNS = XFCE_ITEM_LIST_MODEL_COLUMN_USER + 2;

// Signal emitter for the store and view: GObject connection order, blocking
// by handler id (g_signal_handler_block) and a boolean "stop" accumulator.
export class Emitter {
	private next = 1;
	private readonly handlers = new Map<number, { name: string; callback: (...args: any[]) => unknown; blocked: number }>();
	connect(name: string, callback: (sender: any, ...args: any[]) => unknown): number {
		const id = this.next++;
		this.handlers.set(id, { name, callback, blocked: 0 });
		return id;
	}
	disconnect(id: number): void { this.handlers.delete(id); }
	block(id: number): void { const h = this.handlers.get(id); if (h) h.blocked++; }
	unblock(id: number): void { const h = this.handlers.get(id); if (h && h.blocked) h.blocked--; }
	emit(name: string, ...args: unknown[]): unknown {
		let result: unknown;
		for (const [id, handler] of [...this.handlers]) {
			if (!this.handlers.has(id) || handler.name !== name || handler.blocked) continue;
			result = handler.callback(this, ...args);
		}
		return result;
	}
	emitBoolean(name: string, ...args: unknown[]): boolean {
		for (const [id, handler] of [...this.handlers]) {
			if (!this.handlers.has(id) || handler.name !== name || handler.blocked) continue;
			if (handler.callback(this, ...args) === true) return true;
		}
		return false;
	}
}

// libxfce4ui xfce-item-list-store.c with the model functions it relies on.
// ACTIVE and REMOVABLE default to TRUE (xfce-item-list-store.c:210).
export class XfceItemListStore extends Emitter {
	private rows: unknown[][] = [];
	private listFlags = XFCE_ITEM_LIST_MODEL_NONE;
	constructor(readonly nColumns: number) { super(); }
	getListFlags(): number { return this.listFlags; }
	setListFlags(flags: number): void {
		if (flags === this.listFlags) return;
		this.listFlags = flags;
		this.emit('notify::list-flags');
	}
	getNItems(): number { return this.rows.length; }
	getItemValue(index: number, column: number): unknown { return this.rows[index]?.[column]; }
	test(index: number, column: number): boolean {
		if (index < 0 || index >= this.rows.length) return false;
		return Boolean(this.rows[index][column]);
	}
	testAll(indexes: readonly number[], column: number): boolean {
		return indexes.every(index => this.test(index, column));
	}
	clear(): void {
		for (let i = this.rows.length - 1; i >= 0; i--) this.remove(i);
	}
	insertWithValues(index: number, values: Record<number, unknown>): number {
		const row: unknown[] = new Array(this.nColumns).fill(null);
		row[XFCE_ITEM_LIST_MODEL_COLUMN_ACTIVE] = true;
		row[XFCE_ITEM_LIST_MODEL_COLUMN_ACTIVABLE] = false;
		row[XFCE_ITEM_LIST_MODEL_COLUMN_EDITABLE] = false;
		row[XFCE_ITEM_LIST_MODEL_COLUMN_REMOVABLE] = true;
		for (const [column, value] of Object.entries(values)) row[Number(column)] = value;
		if (index < 0 || index > this.rows.length) index = this.rows.length;
		this.rows.splice(index, 0, row);
		this.emit('row-inserted', index);
		return index;
	}
	// xfce_item_list_model_move: before-move-item, then reorder
	move(sourceIndex: number, destIndex: number): void {
		const n = this.rows.length;
		if (sourceIndex < 0 || sourceIndex >= n || destIndex < 0 || destIndex >= n) return;
		if (sourceIndex === destIndex) return;
		this.emit('before-move-item', sourceIndex, destIndex);
		const [row] = this.rows.splice(sourceIndex, 1);
		this.rows.splice(destIndex, 0, row);
		this.emit('rows-reordered');
	}
	// xfce_item_list_model_remove: before-remove-item, then delete
	remove(index: number): boolean {
		if (index < 0 || index >= this.rows.length) return false;
		this.emit('before-remove-item', index);
		this.rows.splice(index, 1);
		this.emit('row-deleted', index);
		this.emit('after-remove-item', index);
		return true;
	}
	// xfce_item_list_model_changed
	changed(): void { this.emit('changed'); }
}

// GtkTreeSelection of the item list view, by row index
export interface ItemListSelection {
	getSelectedRows(): number[];
	selectIndex(index: number): void;
	unselectAll(): void;
	setCursor(index: number): void;
	scrollToCell(index: number, useAlign: boolean): void;
}

export interface ItemListAction {
	readonly name: string;
	label: string;
	tooltip: string;
	iconName: string;
	movement: boolean;
	hideInContextMenu: boolean;
	enabled: boolean;
	activate(): void;
}

// libxfce4ui xfce-item-list-view.c without its widgets: the menu model from
// the store flags (read_model_flags), action sensitivity (update_actions)
// and the move, add, remove, edit, reset, Delete key and row activation
// handlers. The view renders `menu` as buttons and a context menu.
export class XfceItemListView extends Emitter {
	model?: XfceItemListStore;
	readonly menu: ItemListAction[] = [];
	private modelHandlers: number[] = [];
	readonly upAction: ItemListAction;
	readonly downAction: ItemListAction;
	readonly addAction: ItemListAction;
	readonly removeAction: ItemListAction;
	readonly editAction: ItemListAction;
	readonly resetAction: ItemListAction;
	reorderable = false;
	constructor(readonly selection: ItemListSelection) {
		super();
		const action = (name: string, activate: () => void): ItemListAction =>
			({ name, label: '', tooltip: '', iconName: '', movement: false, hideInContextMenu: false, enabled: true, activate });
		this.upAction = action('xfce-item-list-view.move-item-up', () => this.moveItem(-1));
		this.downAction = action('xfce-item-list-view.move-item-down', () => this.moveItem(1));
		this.addAction = action('xfce-item-list-view.add-item', () => this.addItem());
		this.removeAction = action('xfce-item-list-view.remove-item', () => this.removeItem());
		this.editAction = action('xfce-item-list-view.edit-item', () => this.editItem());
		this.resetAction = action('xfce-item-list-view.reset', () => this.reset());
	}
	getModel(): XfceItemListStore | undefined { return this.model; }
	setModel(model: XfceItemListStore | undefined): void {
		if (this.model) for (const id of this.modelHandlers) this.model.disconnect(id);
		this.modelHandlers = [];
		this.model = model;
		if (model) {
			this.modelHandlers.push(model.connect('notify::list-flags', () => this.readModelFlags()));
			for (const name of ['row-inserted', 'row-deleted', 'rows-reordered'])
				this.modelHandlers.push(model.connect(name, () => this.emit('model-changed')));
		}
		this.readModelFlags();
		this.updateActions();
	}
	// xfce_item_list_view_get_selected_items
	getSelectedItems(): number[] {
		return this.selection.getSelectedRows().slice().sort((a, b) => a - b);
	}
	private addMenuItem(index: number, movement: boolean, hide: boolean, label: string, tooltip: string, iconName: string, action: ItemListAction): void {
		Object.assign(action, { label, tooltip, iconName, movement, hideInContextMenu: hide });
		this.menu.splice(index, 0, action);
	}
	// g_menu_append_item on xfce_item_list_view_get_menu
	appendMenuItem(action: ItemListAction): void {
		this.menu.push(action);
		this.emit('menu-changed');
	}
	// xfce_item_list_view_read_model_flags
	readModelFlags(): void {
		const standard = [this.upAction, this.downAction, this.addAction, this.removeAction, this.editAction, this.resetAction];
		for (let i = 0; i < this.menu.length; i++) if (standard.includes(this.menu[i])) this.menu.splice(i--, 1);
		const flags = this.model ? this.model.getListFlags() : XFCE_ITEM_LIST_MODEL_NONE;
		let index = 0;
		if (flags & XFCE_ITEM_LIST_MODEL_REORDERABLE) {
			this.reorderable = true;
			this.addMenuItem(index++, true, false, 'Move _up', 'Move currently selected item up by one row', 'go-up-symbolic', this.upAction);
			this.addMenuItem(index++, true, false, 'Move _down', 'Move currently selected item down by one row', 'go-down-symbolic', this.downAction);
		} else {
			this.reorderable = false;
		}
		if (flags & XFCE_ITEM_LIST_MODEL_ADDABLE)
			this.addMenuItem(index++, false, false, '_Add new item', 'Add new item', 'list-add-symbolic', this.addAction);
		if (flags & XFCE_ITEM_LIST_MODEL_REMOVABLE)
			this.addMenuItem(index++, false, false, '_Remove', 'Remove currently selected items', 'list-remove-symbolic', this.removeAction);
		if (flags & XFCE_ITEM_LIST_MODEL_EDITABLE)
			this.addMenuItem(index++, false, false, '_Edit', 'Edit the currently selected item', 'document-edit-symbolic', this.editAction);
		if (flags & XFCE_ITEM_LIST_MODEL_RESETTABLE)
			this.addMenuItem(index++, false, true, 'Reset to de_faults', 'Reset all items to default settings', 'document-revert-symbolic', this.resetAction);
		this.emit('menu-changed');
	}
	// xfce_item_list_view_update_actions
	updateActions(): void {
		const sel = this.getSelectedItems(), model = this.model;
		const n = model?.getNItems() ?? 0;
		this.upAction.enabled = sel.length === 1 && sel[0] > 0;
		this.downAction.enabled = sel.length === 1 && sel[0] + 1 < n;
		this.editAction.enabled = sel.length === 1 && !!model?.test(sel[0], XFCE_ITEM_LIST_MODEL_COLUMN_EDITABLE);
		this.removeAction.enabled = sel.length > 0 && !!model?.testAll(sel, XFCE_ITEM_LIST_MODEL_COLUMN_REMOVABLE);
		this.emit('actions-changed');
	}
	// the tree selection "changed" signal: update_actions runs first since
	// the view connects it in xfce_item_list_view_init
	selectionChanged(): void {
		this.updateActions();
		this.emit('selection-changed');
	}
	// xfce_item_list_view_move_item
	private moveItem(direction: number): void {
		const sel = this.getSelectedItems();
		if (sel.length !== 1 || !this.model) return;
		const newIndex = direction > 0 ? sel[0] + 1 : sel[0] - 1;
		this.model.move(sel[0], newIndex);
		this.selection.scrollToCell(newIndex, false);
		this.selection.setCursor(newIndex);
	}
	// xfce_item_list_view_add_item
	private addItem(): void {
		const stop = this.emitBoolean('add-item');
		if (!stop && this.model) {
			const n = this.model.getNItems();
			if (n > 0) this.selection.setCursor(n - 1);
		}
	}
	// xfce_item_list_view_remove_item
	private removeItem(): void {
		const sel = this.getSelectedItems();
		const stop = this.emitBoolean('remove-items', sel, sel.length);
		if (!stop) this.removeItemsNow(sel);
	}
	// the non-stopped branch of xfce_item_list_view_remove_item; a handler
	// that confirms asynchronously stops the emission and calls this later
	removeItemsNow(sel: readonly number[]): void {
		if (!this.model) return;
		for (let i = sel.length - 1; i >= 0; --i) this.model.remove(sel[i]);
		this.selection.unselectAll();
	}
	// xfce_item_list_view_edit_item
	private editItem(): void {
		const sel = this.getSelectedItems();
		if (sel.length === 1) {
			const stop = this.emitBoolean('edit-item', sel[0]);
			if (!stop) this.model?.changed();
		}
	}
	// xfce_item_list_view_reset
	private reset(): void {
		if (!this.emitBoolean('reset-items')) this.model?.changed();
	}
	// xfce_item_list_view_tree_key_released
	keyReleased(key: string): void {
		if (key === 'Delete' && this.removeAction.enabled) this.removeAction.activate();
	}
	// xfce_item_list_view_row_activate
	rowActivate(): void {
		if (this.editAction.enabled) this.editAction.activate();
	}
	// xfce_item_list_view_recreate_context_menu
	contextMenu(): ItemListAction[] {
		return this.menu.filter(item => item.label && !item.hideInContextMenu);
	}
}

// common/panel-utils.c: panel_utils_populate_output_list. A connector seen
// twice, or a missing one, gets a "Monitor %d" title and a unique name.
export function panelUtilsPopulateOutputList(
	store: PrefsListStore, combo: PrefsComboBox, outputName: string | null,
	monitors: readonly OutputMonitor[], state: { outputSelected: boolean; n: number },
): void {
	const connectors = new Set<string>();
	for (let i = 0; i < monitors.length; i++) {
		const connector = monitors[i].connector;
		let name: string, title: string;
		if (!connector || connectors.has(connector)) {
			title = printf('Monitor %d', i + 1);
			name = connector ? 'monitor-' + i + '-' + connector : 'monitor-' + i;
		} else {
			connectors.add(connector);
			name = connector;
			title = name;
		}
		const iter = store.insertWithValues(state.n++, [name, title]);
		if (!state.outputSelected && name === outputName) {
			combo.setActive(iter);
			state.outputSelected = true;
		}
	}
}

// C rint rounds ties to even in the default floating point environment
export function rint(value: number): number {
	const floor = Math.floor(value);
	const diff = value - floor;
	if (diff > 0.5) return floor + 1;
	if (diff < 0.5) return floor;
	return floor % 2 === 0 ? floor : floor + 1;
}

const isEmpty = (value: string | null | undefined): boolean => value == null || value === '';

// G_DEFINE_FINAL_TYPE (PanelPreferencesDialog, ..., GTK_TYPE_BUILDER):
// class_init only installs finalize; dialog_singleton is below.
export class PanelPreferencesDialog {
	readonly application: PreferencesApplication;
	active: PreferencesWindow | null = null;
	bindings: GBinding[] = [];
	readonly itemView: XfceItemListView;
	readonly store: XfceItemListStore;
	readonly about: ItemListAction;
	private itemsChangedHandler = 0;
	private itemsChangedBlocked = 0;
	private bgImageNotifyHandler = 0;
	private bgImageNotifyBlocked = 0;
	private bgImageFileSetBlocked = 0;
	private lengthMaxHandler = 0;
	private outputChangedBlocked = 0;
	private panelComboboxBlocked = 0;
	private beforeItemRemoveHandler = 0;
	private finalized = false;

	// panel_preferences_dialog_init
	constructor(readonly builder: PreferencesBuilder, application: PreferencesApplication) {
		this.application = application;

		// block autohide
		this.application.windowsBlocked(true);

		// get the dialog
		const window = this.object<PrefsDialogWindow>('dialog');
		window.connect('response', (_sender, response: number) => this.response(window, response));

		// panel selector buttons and combobox
		this.object('panel-add').connect('clicked', () => this.panelAdd());
		this.object('panel-remove').connect('clicked', () => this.panelRemove());
		this.object('panel-combobox').connect('changed', () => {
			if (!this.panelComboboxBlocked) this.panelComboboxChanged();
		});
		// XfwScreen "monitors-changed": the view calls monitorsChanged

		// check if xfce4-panel-profiles or panel-switch are installed and if either is show the button
		const profiles = this.object('panel-profiles');
		const pathOld = this.application.findProgramInPath('xfpanel-switch');
		const pathNew = this.application.findProgramInPath('xfce4-panel-profiles');
		if (!pathNew && !pathOld) profiles.setVisible(false);
		this.object('panel-switch').connect('clicked', () => this.panelSwitch());

		// general tab
		this.object('keep-below').setVisible(gtkLayerIsSupported() && !this.application.forceAllExternal());

		// appearance tab
		this.object('background-style').connect('changed', () => this.bgStyleChanged());

		// icon size switch, handling enabling/disabling of custom icon sizes
		this.object('icon-size-spinbutton').connect('value-changed', () => this.iconSizeChanged());
		this.object('icon-size-switch').connect('state-set', (_sender, state: boolean) => this.iconSizeStateSet(state));

		const composited = this.object('composited');
		composited.connect('notify::visible', () => this.bgStyleChanged());
		const info = this.object('composited-info');
		new GBinding(composited, 'sensitive', info, 'visible', G_BINDING_SYNC_CREATE | G_BINDING_INVERT_BOOLEAN);

		const xfwm4 = this.object('xfwm4-settings');
		xfwm4.setVisible(this.application.findProgramInPath('xfwm4-tweaks-settings'));
		xfwm4.connect('clicked', () => this.compositingClicked());

		this.object('background-image').connect('file-set', () => {
			if (!this.bgImageFileSetBlocked) this.bgImageFileSet();
		});

		// create store for panel items
		this.store = new XfceItemListStore(N_ITEM_COLUMNS);
		this.store.connect('before-move-item', (_s, source: number, dest: number) => this.beforeItemMove(source, dest));
		this.beforeItemRemoveHandler = this.store.connect('before-remove-item', (_s, index: number) => this.beforeItemRemove(index));

		// build tree for panel items
		this.itemView = this.builder.itemView;
		this.itemView.connect('remove-items', (_s, items: number[], n: number) => this.itemsRemove(items, n));
		this.itemView.connect('add-item', () => this.itemAdd());
		this.itemView.connect('edit-item', (_s, index: number) => this.itemProperties(index));
		this.itemView.setModel(this.store);

		// create "About" action
		this.about = {
			name: 'xfce-item-list-view.about', label: '_About', tooltip: 'Show about information of the currently selected item',
			iconName: 'help-about-symbolic', movement: false, hideInContextMenu: false, enabled: false,
			activate: () => this.itemAbout(),
		};
		this.itemView.appendMenuItem(this.about);

		// setup tree selection (GTK_SELECTION_MULTIPLE is set by the view)
		this.itemView.connect('selection-changed', () => this.itemSelectionChanged());

		// connect the output changed signal
		this.object('output-name').connect('changed', () => {
			if (!this.outputChangedBlocked) this.outputChanged();
		});

		// connect the autohide behavior changed signal
		this.object('autohide-behavior').connect('changed', () => this.autohideChanged());
	}

	private object<T extends PrefsObject = PrefsWidget>(id: string): T {
		const object = this.builder.getObject<T>(id);
		if (!object) throw Error('panel-preferences-dialog.glade has no object ' + id);
		return object;
	}

	isFinalized(): boolean { return this.finalized; }

	// panel_preferences_dialog_finalize
	finalize(): void {
		if (this.finalized) return;
		this.finalized = true;

		// unblock autohide
		this.application.windowsBlocked(false);

		// free bindings list (g_slist_free; the bindings die with the widgets)
		for (const binding of this.bindings) binding.unbind();
		this.bindings = [];

		if (this.active !== null) {
			// disconnect changed signal
			if (this.itemsChangedHandler !== 0) this.active.disconnect(this.itemsChangedHandler);
			if (this.bgImageNotifyHandler !== 0) this.active.disconnect(this.bgImageNotifyHandler);
			if (this.lengthMaxHandler !== 0) this.active.disconnect(this.lengthMaxHandler);
		}

		// deselect all windows
		if (!this.application.itemDialogVisible()) this.application.windowSelect(null);

		if (dialogSingleton === this) dialogSingleton = null;
	}

	// panel_preferences_dialog_response
	response(window: PrefsDialogWindow, responseId: number): void {
		if (responseId === RESPONSE_HELP) {
			this.application.showHelp('preferences');
		} else {
			window.destroy();
			this.finalize();
		}
	}

	// panel_preferences_dialog_bindings_unbind
	bindingsUnbind(): void {
		for (const binding of this.bindings) binding.unbind();
		this.bindings = [];

		// disconnect image watch
		if (this.bgImageNotifyHandler !== 0) {
			if (this.active !== null) this.active.disconnect(this.bgImageNotifyHandler);
			this.bgImageNotifyHandler = 0;
		}

		if (this.active !== null && this.lengthMaxHandler !== 0) {
			this.active.disconnect(this.lengthMaxHandler);
			this.lengthMaxHandler = 0;
		}
	}

	// panel_preferences_dialog_bindings_add
	bindingsAdd(property1: string, property2: string, flags: number): void {
		const object = this.object<PrefsObject>(property1);
		const binding = new GBinding(this.active!, property1, object, property2,
			flags ? flags : G_BINDING_SYNC_CREATE | G_BINDING_BIDIRECTIONAL);
		this.bindings.unshift(binding);
	}

	// panel_preferences_dialog_bindings_update
	bindingsUpdate(): void {
		let selectorVisible = true;
		let spanMonitorsSensitive = false;

		// leave when there is no active panel
		if (this.active === null) return;

		// hook up the bindings
		this.bindingsAdd('mode', 'active', 0);
		this.bindingsAdd('span-monitors', 'active', 0);
		this.bindingsAdd('position-locked', 'active', 0);
		this.bindingsAdd('autohide-behavior', 'active', 0);
		this.bindingsAdd('enable-struts', 'active', 0);
		this.bindingsAdd('keep-below', 'active', 0);
		this.bindingsAdd('size', 'value', 0);
		this.bindingsAdd('nrows', 'value', 0);
		this.bindingsAdd('length-adjust', 'active', 0);
		this.bindingsAdd('enter-opacity', 'value', 0);
		this.bindingsAdd('leave-opacity', 'value', 0);
		this.bindingsAdd('composited', 'sensitive', G_BINDING_SYNC_CREATE);
		this.bindingsAdd('background-style', 'active', 0);
		this.bindingsAdd('background-rgba', 'rgba', 0);
		this.bindingsAdd('icon-size', 'value', 0);
		this.bindingsAdd('dark-mode', 'active', 0);
		this.bindingsAdd('border-width', 'value', 0);

		// watch image changes from the panel
		this.bgImageNotifyHandler = this.active.connect('notify::background-image', () => {
			if (!this.bgImageNotifyBlocked) this.bgImageNotified();
		});
		this.bgImageNotified();

		// manage panel length
		this.lengthMaxNotified();
		this.lengthMaxHandler = this.active.connect('notify::length-max', () => this.lengthMaxNotified());
		const length = this.object<PrefsAdjustment>('length');
		const binding = new GBinding(this.active, 'length', length, 'value', G_BINDING_SYNC_CREATE | G_BINDING_BIDIRECTIONAL,
			value => this.lengthTransformTo(value), value => this.lengthTransformFrom(value));
		this.bindings.unshift(binding);

		// get run mode of the driver (multiple monitors or randr)
		const nMonitors = this.application.nMonitors();

		// update the output selector
		const object = this.object<PrefsComboBox>('output-name');
		this.outputChangedBlocked++;
		const store = this.object<PrefsListStore>('output-store');
		store.clear();
		const outputName = this.active.getProperty<string | null>('output-name') ?? null;
		const state = { outputSelected: false, n: 0 };

		if (nMonitors > 1 || !isEmpty(outputName)) {
			let iter = store.insertWithValues(state.n++, ['Automatic', 'Automatic']);
			if (isEmpty(outputName) || outputName === 'Automatic') {
				object.setActive(iter);
				state.outputSelected = true;
				spanMonitorsSensitive = true;
			}
			iter = store.insertWithValues(state.n++, ['Primary', 'Primary']);
			if (outputName === 'Primary') {
				object.setActive(iter);
				state.outputSelected = true;
				spanMonitorsSensitive = false;
			}

			if (nMonitors >= 1)
				panelUtilsPopulateOutputList(store, object, outputName, this.application.monitors(), state);

			// add the output from the config if still nothing has been selected
			if (!state.outputSelected && !isEmpty(outputName)) {
				iter = store.insertWithValues(state.n++, [outputName, outputName]);
				object.setActive(iter);
			}
		} else {
			// hide the selector
			selectorVisible = false;
			spanMonitorsSensitive = true;
		}

		this.outputChangedBlocked--;

		// update visibility of the output selector
		this.object('output-label').setProperty('visible', selectorVisible);
		this.object('output-name').setProperty('visible', selectorVisible);

		// monitor spanning is only active when no output is selected
		const span = this.object('span-monitors');
		span.setSensitive(spanMonitorsSensitive);
		span.setProperty('visible', nMonitors > 1 && WINDOWING_IS_X11);

		// update sensitivity of "don't reserve space on borders" option
		this.autohideChanged();

		// update visibility of the "icon-size" widgets
		const spin = this.object<PrefsSpinButton>('icon-size-spinbutton');
		const iconSizeSet = spin.getValueAsInt() !== 0;
		this.object<PrefsRevealer>('icon-size-revealer').setRevealChild(iconSizeSet);
		this.object<PrefsSwitch>('icon-size-switch').setState(!iconSizeSet);
	}

	// panel_preferences_dialog_output_changed
	outputChanged(): void {
		const combobox = this.object<PrefsComboBox>('output-name');
		const iter = combobox.getActive();
		if (iter < 0 || this.active === null) return;
		const store = this.object<PrefsListStore>('output-store');
		const outputName = store.get(iter, 0) as string | null;
		this.active.setProperty('output-name', outputName);

		// monitor spanning does not work when an output is selected
		const span = this.object('span-monitors');
		span.setSensitive(outputName == null || outputName === 'Automatic');
	}

	// panel_preferences_dialog_autohide_changed
	autohideChanged(): void {
		const combobox = this.object<PrefsComboBox>('autohide-behavior');
		const struts = this.object('enable-struts');
		const below = this.object('keep-below');

		// make "don't reserve space on borders" sensitive only when autohide is disabled
		const sensitive = combobox.getActive() === 0;
		struts.setSensitive(sensitive);
		below.setSensitive(sensitive);
	}

	// panel_preferences_dialog_bg_style_changed
	bgStyleChanged(): void {
		if (this.active === null) return;
		const active = this.object<PrefsComboBox>('background-style').getActive();
		const composited = Boolean(this.active.getProperty('composited'));
		this.object<PrefsColorChooser>('background-rgba').setUseAlpha(composited);
		this.object('background-rgba-label').setProperty('visible', active === 1);
		this.object('background-rgba').setProperty('visible', active === 1);
		this.object('background-image-label').setProperty('visible', active === 2);
		this.object('background-image').setProperty('visible', active === 2);
	}

	// panel_preferences_dialog_bg_image_file_set
	bgImageFileSet(): void {
		if (this.active === null) return;
		this.bgImageNotifyBlocked++;
		const uri = this.object<PrefsFileChooser>('background-image').getUri();
		this.active.setProperty('background-image', uri);
		this.bgImageNotifyBlocked--;
	}

	// panel_preferences_dialog_bg_image_notified
	bgImageNotified(): void {
		if (this.active === null) return;
		const button = this.object<PrefsFileChooser>('background-image');
		this.bgImageFileSetBlocked++;
		const uri = this.active.getProperty<string | null>('background-image');
		button.setUri(uri != null ? uri : '');
		this.bgImageFileSetBlocked--;
	}

	// panel_preferences_dialog_length_max_notified
	lengthMaxNotified(): void {
		if (this.active === null) return;
		const adjust = this.object<PrefsAdjustment>('length');
		const lengthMax = Number(this.active.getProperty('length-max'));
		adjust.setProperty('upper', lengthMax);
		const length = Number(this.active.getProperty('length'));
		adjust.setValue(lengthMax * length / 100);
	}

	// panel_preferences_dialog_length_transform_to
	lengthTransformTo(fromValue: unknown): { ok: boolean; value?: unknown } {
		const adjust = this.object<PrefsAdjustment>('length');
		const length = Number(fromValue);
		const upper = Number(adjust.getProperty('upper'));
		return { ok: true, value: rint(upper * length / 100) };
	}

	// panel_preferences_dialog_length_transform_from
	lengthTransformFrom(fromValue: unknown): { ok: boolean; value?: unknown } {
		const adjust = this.object<PrefsAdjustment>('length');
		const length = Number(fromValue);
		const upper = Number(adjust.getProperty('upper'));
		return { ok: true, value: 100 * length / upper };
	}

	// panel_preferences_dialog_panel_sensitive
	panelSensitive(): void {
		let locked = true;
		if (this.active !== null) locked = this.active.getLocked();

		const windows = this.application.getWindows();
		this.object('panel-remove').setSensitive(!locked && windows.length > 1);
		this.object('panel-add').setSensitive(!this.application.getLocked());
		this.object('notebook').setSensitive(!locked);

		if (locked) {
			this.store.setListFlags(XFCE_ITEM_LIST_MODEL_NONE);
		} else {
			this.store.setListFlags(XFCE_ITEM_LIST_MODEL_REORDERABLE | XFCE_ITEM_LIST_MODEL_ADDABLE
				| XFCE_ITEM_LIST_MODEL_REMOVABLE | XFCE_ITEM_LIST_MODEL_EDITABLE);
		}
	}

	// panel_preferences_dialog_panel_combobox_changed
	panelComboboxChanged(): void {
		const combobox = this.object<PrefsComboBox>('panel-combobox');

		// disconnect signal we used to monitor changes in the itembar
		if (this.active !== null && this.itemsChangedHandler !== 0) {
			this.active.disconnect(this.itemsChangedHandler);
			this.itemsChangedHandler = 0;
		}

		// remove all the active bindings
		this.bindingsUnbind();

		// set the selected window
		const iter = combobox.getActive();
		if (iter >= 0) {
			const store = this.object<PrefsListStore>('panel-store');
			const panelId = Number(store.get(iter, 0));
			this.active = this.application.getWindow(panelId) ?? null;
		} else {
			this.active = null;
		}

		this.application.windowSelect(this.active);

		if (this.active !== null) {
			this.itemsChangedHandler = this.active.connect('items-changed', () => {
				if (!this.itemsChangedBlocked) this.itemStoreRebuild();
			});

			// rebind the dialog bindings
			this.bindingsUpdate();

			// update the items treeview
			this.itemStoreRebuild();
		}

		this.panelSensitive();
	}

	// panel_preferences_dialog_monitors_changed
	monitorsChanged(): void {
		this.panelComboboxChanged();
	}

	// panel_preferences_dialog_panel_combobox_rebuild
	panelComboboxRebuild(panelId: number): boolean {
		const store = this.object<PrefsListStore>('panel-store');
		const combo = this.object<PrefsComboBox>('panel-combobox');
		let selected = false;

		// block signal
		this.panelComboboxBlocked++;

		// empty the combo box
		store.clear();

		// add new names
		const windows = this.application.getWindows();
		for (let i = 0; i < windows.length; i++) {
			// I18N: panel combo box in the preferences dialog
			const id = windows[i].id;
			const iter = store.insertWithValues(i, [id, printf('Panel %d', id)]);
			if (id === panelId) {
				// select panel id
				combo.setActive(iter);
				selected = true;
			}
		}

		// unblock signal
		this.panelComboboxBlocked--;

		if (selected) this.panelComboboxChanged();

		this.panelSensitive();

		return selected;
	}

	// panel_preferences_dialog_panel_add: the window is created by the
	// worker; panelAddFinished runs the rest once the snapshot has it
	panelAdd(): void {
		this.application.newWindow();
	}

	panelAddFinished(panelId: number): void {
		// rebuild the selector
		this.panelComboboxRebuild(panelId);
	}

	// panel_preferences_dialog_panel_remove
	panelRemove(): void {
		const active = this.active;
		if (active === null) return;

		// leave if the window is locked
		if (active.getLocked()) return;

		const text = 'The panel and plugin configurations will be permanently removed';
		const label = '_Remove';
		this.application.confirm('list-remove', label, text, printf('Are you sure you want to remove panel %d?', active.id), confirmed => {
			if (!confirmed || this.finalized || this.active !== active) return;

			// release the bindings
			this.bindingsUnbind();

			// get new panel id to be selected
			const windows = this.application.getWindows();
			const index = windows.indexOf(active);
			const id = index >= 0 && index + 1 < windows.length ? windows[index + 1].id : windows[0].id;

			// remove the panel, plugins and configuration
			this.application.removeWindow(active);
			this.active = null;

			// rebuild the selector
			this.panelComboboxRebuild(id);
		});
	}

	// panel_preferences_dialog_icon_size_state_set
	iconSizeStateSet(state: boolean): boolean {
		const spinbutton = this.object<PrefsSpinButton>('icon-size-spinbutton');
		const revealer = this.object<PrefsRevealer>('icon-size-revealer');

		// we set the icon-size to 0 for auto-handling
		if (state) {
			spinbutton.setValue(0);
		} else {
			// if the setting is initially enabled we start at the low default of 16px
			if (spinbutton.getValue() === 0) spinbutton.setValue(16);
		}

		revealer.setRevealChild(!state);
		this.object<PrefsSwitch>('icon-size-switch').setState(state);

		return true;
	}

	// panel_preferences_dialog_icon_size_changed
	iconSizeChanged(): void {
		const button = this.object<PrefsSpinButton>('icon-size-spinbutton');
		const object = this.object<PrefsSwitch>('icon-size-switch');

		// 0 means the setting is disabled (icon-size-switch's state == true) so the lower value
		// of the spinbutton has to be 0. however, we want to set 16px as the reasonable lower limit for icons.
		if (button.getValueAsInt() < 16 && object.getState()) button.setValue(16);
	}

	// panel_preferences_dialog_compositing_clicked
	compositingClicked(): void {
		if (this.application.findProgramInPath('xfwm4-tweaks-settings'))
			this.application.launchCommandLine('xfwm4-tweaks-settings', 'Window Manager Tweaks');
	}

	// panel_preferences_dialog_panel_switch
	panelSwitch(): void {
		const pathOld = this.application.findProgramInPath('xfpanel-switch');
		const pathNew = this.application.findProgramInPath('xfce4-panel-profiles');
		if (!pathOld && !pathNew) return;

		// first try the new name of the executable, then the old
		if (pathNew) this.application.spawnCommandLineAsync('xfce4-panel-profiles');
		else if (pathOld) this.application.spawnCommandLineAsync('xfpanel-switch');
	}

	// panel_preferences_dialog_item_get_selected
	itemGetSelected(returnList?: { list: number[] }): { provider: number | null; iter: number } {
		let provider: number | null = null;
		let iter = -1;
		const paths = this.itemView.selection.getSelectedRows();
		if (paths.length > 0) {
			// get the first selected provider
			iter = paths[0];
			provider = this.store.getItemValue(iter, ITEM_COLUMN_PROVIDER) as number;

			// get the list of selected providers
			if (returnList) returnList.list = paths.map(path => this.store.getItemValue(path, ITEM_COLUMN_PROVIDER) as number);
		}
		return { provider, iter };
	}

	// panel_preferences_dialog_item_store_rebuild
	itemStoreRebuild(): void {
		if (this.active === null) return;

		// memorize selected item
		const selectedList = { list: [] as number[] };
		this.itemGetSelected(selectedList);
		const selected = selectedList.list;
		const selection = this.itemView.selection;

		this.store.block(this.beforeItemRemoveHandler);
		this.store.clear();
		this.store.unblock(this.beforeItemRemoveHandler);

		// add items to the store
		const items = this.active.getItems();
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			let displayName: string;
			let icon: PreferencesIcon;

			// treat launchers as a special case
			if (item.name !== 'launcher' || !item.launcher) {
				displayName = item.moduleDisplayName ?? '';
				icon = { themed: item.moduleIconName };
			} else {
				displayName = item.launcher.displayName;
				icon = item.launcher.icon;
			}

			let name: string, tooltip: string;
			if (item.external) {
				// I18N: append (external) in the preferences dialog if the plugin runs external
				name = printf('%s <span color="grey" size="small">(external)</span>', displayName);
				tooltip = printf('Internal name: %s-%d\nPID: %d', item.name, item.uniqueId, item.pid);
			} else {
				name = displayName;
				tooltip = printf('Internal name: %s-%d', item.name, item.uniqueId);
			}

			const index = this.store.insertWithValues(i, {
				[XFCE_ITEM_LIST_MODEL_COLUMN_ICON]: icon,
				[XFCE_ITEM_LIST_MODEL_COLUMN_NAME]: name,
				[XFCE_ITEM_LIST_MODEL_COLUMN_TOOLTIP]: tooltip,
				[XFCE_ITEM_LIST_MODEL_COLUMN_EDITABLE]: item.showConfigure,
				[ITEM_COLUMN_PROVIDER]: item.uniqueId,
				[ITEM_COLUMN_ABOUT]: item.showAbout,
			});

			// reconstruct selection
			if (selected.includes(item.uniqueId)) selection.selectIndex(index);
		}

		// scroll to selection
		const rows = selection.getSelectedRows();
		if (rows.length) selection.scrollToCell(rows[0], true);
	}

	// panel_preferences_dialog_before_item_move
	beforeItemMove(_sourceIndex: number, destIndex: number): void {
		const { provider } = this.itemGetSelected();
		if (provider === null || this.active === null) return;

		// get the provider position on the panel
		const position = this.active.getItems().findIndex(item => item.uniqueId === provider);
		if (position !== -1) {
			// block the changed signal
			this.itemsChangedBlocked++;

			// move the item on the panel and save the new ids
			this.application.reorderChild(this.active, provider, destIndex);

			// unblock the changed signal
			this.itemsChangedBlocked--;
		}
	}

	// panel_preferences_dialog_items_remove: xfce_dialog_confirm answers
	// asynchronously, so the emission is always stopped here and the
	// confirmed branch removes the items through removeItemsNow
	itemsRemove(items: readonly number[], _nItems: number): boolean {
		const selectedList = { list: [] as number[] };
		this.itemGetSelected(selectedList);
		const selected = selectedList.list;
		if (selected.length) {
			const label = 'Remove';
			let primary: string, secondary: string;
			const nSelected = selected.length;
			if (nSelected === 1) {
				const item = this.active?.getItems().find(entry => entry.uniqueId === selected[0]);
				primary = printf('Are you sure that you want to remove "%s"?', item?.moduleDisplayName ?? '');
				secondary = 'If you remove the item from the panel, it is permanently lost.';
			} else {
				primary = printf('Are you sure that you want to remove these %d items?', nSelected);
				secondary = 'If you remove them from the panel, they are permanently lost.';
			}

			// create question dialog (similar code is also in xfce-panel-plugin.c)
			const indexes = [...items];
			const active = this.active;
			this.application.confirm('list-remove', label, secondary, primary, confirmed => {
				if (confirmed && !this.finalized && this.active === active) this.itemView.removeItemsNow(indexes);
			});
		}

		// stop propagation
		return true;
	}

	// panel_preferences_dialog_before_item_remove
	beforeItemRemove(index: number): void {
		if (this.active === null) return;
		this.itemsChangedBlocked++;
		const provider = this.store.getItemValue(index, ITEM_COLUMN_PROVIDER) as number;
		this.application.providerRemove(this.active, provider);
		this.itemsChangedBlocked--;
	}

	// panel_preferences_dialog_item_add
	itemAdd(): boolean {
		this.application.itemDialogShow(this.active);

		// stop propagation
		return true;
	}

	// panel_preferences_dialog_item_properties
	itemProperties(_index: number): boolean {
		const { provider } = this.itemGetSelected();
		if (provider !== null) this.application.showConfigure(provider);

		// don't stop propagation
		return false;
	}

	// panel_preferences_dialog_item_about
	itemAbout(): void {
		const { provider } = this.itemGetSelected();
		if (provider !== null) this.application.showAbout(provider);
	}

	// panel_preferences_dialog_item_selection_changed
	itemSelectionChanged(): void {
		const selItems = this.itemView.getSelectedItems();
		const model = this.itemView.getModel();

		// update sensitivity of actions
		this.about.enabled = selItems.length === 1 && !!model?.test(selItems[0], ITEM_COLUMN_ABOUT);
		this.itemView.emit('actions-changed');
	}
}

let dialogSingleton: PanelPreferencesDialog | null = null;

export type PreferencesDialogFactory = () => PreferencesBuilder;

// panel_preferences_dialog_show_internal. socket_window is always 0: the X11
// plug embedding (ENABLE_X11) is not compiled into the wasm panel, and the
// Wayland "prefs-dialog-item" selection never applies on Broadway.
export function panelPreferencesDialogShowInternal(active: PreferencesWindow | null, application: PreferencesApplication, factory: PreferencesDialogFactory): PanelPreferencesDialog | null {
	// check if not the entire application is locked
	if (application.kioskWarning()) return null;

	if (dialogSingleton === null) {
		// create new dialog singleton
		dialogSingleton = new PanelPreferencesDialog(factory(), application);
	}
	const dialog = dialogSingleton;

	if (active === null) {
		// select first window
		const windows = dialog.application.getWindows();
		if (windows.length) active = windows[0];
	}

	// select the active window in the dialog
	const widget = dialog.builder.getObject<PrefsComboBox>('panel-combobox')!;
	const panelId = active ? active.id : -1;
	if (!dialog.panelComboboxRebuild(panelId)) widget.setActive(0);

	const window = dialog.builder.getObject<PrefsDialogWindow>('dialog')!;

	// show the dialog on the same screen as the panel
	window.present();
	dialog.application.takeDialog(window);
	return dialog;
}

// panel_preferences_dialog_show
export function panelPreferencesDialogShow(active: PreferencesWindow | null, application: PreferencesApplication, factory: PreferencesDialogFactory): PanelPreferencesDialog | null {
	return panelPreferencesDialogShowInternal(active, application, factory);
}

// panel_preferences_dialog_show_from_id (D-Bus DisplayPreferencesDialog)
export function panelPreferencesDialogShowFromId(panelId: number, application: PreferencesApplication, factory: PreferencesDialogFactory): PanelPreferencesDialog | null {
	const window = application.getWindow(panelId) ?? null;
	return panelPreferencesDialogShowInternal(window, application, factory);
}

// panel_preferences_dialog_visible
export function panelPreferencesDialogVisible(): boolean {
	return dialogSingleton !== null;
}

export function panelPreferencesDialogSingleton(): PanelPreferencesDialog | null {
	return dialogSingleton;
}

// Worker side of get_launcher_data: the first desktop file of
// $XDG_CONFIG_HOME/xfce4/panel/launcher-<id>/ gives the item name and icon.
export interface LauncherDataServices {
	getProperty(path: string): Promise<unknown>;
	hasProperty(path: string): Promise<boolean>;
	readFile(path: string): Promise<Uint8Array>;
	// xfce_resource_save_location (XFCE_RESOURCE_CONFIG, ...) base
	configHome: string;
}

// GKeyFile group lookup; the first occurrence of a key wins, like GKeyFile
export function keyFileGroup(text: string, group: string): Map<string, string> | undefined {
	const keys = new Map<string, string>();
	let current: string | undefined;
	let found = false;
	for (const raw of text.split('\n')) {
		const line = raw.replace(/\r$/, '');
		if (!line.trim() || line.startsWith('#')) continue;
		const header = /^\[(.*)\]\s*$/.exec(line);
		if (header) {
			current = header[1];
			if (current === group) found = true;
			continue;
		}
		if (current !== group) continue;
		const eq = line.indexOf('=');
		if (eq < 0) continue;
		const key = line.slice(0, eq).trim();
		if (!keys.has(key)) keys.set(key, line.slice(eq + 1).trim());
	}
	return found ? keys : undefined;
}

// g_key_file_get_string escapes
export function keyFileUnescape(value: string): string {
	return value.replace(/\\([sntr\\])/g, (_m, c: string) => ({ s: ' ', n: '\n', t: '\t', r: '\r', '\\': '\\' })[c]!);
}

export async function readLauncherData(services: LauncherDataServices, uniqueId: number, name: string, moduleIconName: string | null): Promise<{ displayName: string; icon: PreferencesIcon } | undefined> {
	const prop = printf(PLUGINS_PROPERTY_BASE + '/items', uniqueId);
	if (!await services.hasProperty(prop)) return undefined;

	// the property can exist with an empty array
	const desktopFiles = await services.getProperty(prop);
	if (!Array.isArray(desktopFiles) || typeof desktopFiles[0] !== 'string') return undefined;

	const dirname = PANEL_PLUGIN_RELATIVE_PATH + '/' + printf('%s-%d', name, uniqueId);
	const path = services.configHome.replace(/\/$/, '') + '/' + dirname + '/' + desktopFiles[0];
	let text: string;
	try {
		text = new TextDecoder().decode(await services.readFile(path));
	} catch {
		return undefined;
	}
	const keys = keyFileGroup(text, 'Desktop Entry');
	const displayName = keys?.get('Name');
	if (displayName === undefined) return undefined;
	const iconName = keys!.get('Icon');
	let icon: PreferencesIcon;
	if (iconName !== undefined) {
		const unescaped = keyFileUnescape(iconName);
		icon = unescaped.startsWith('/') ? { file: unescaped } : { themed: unescaped };
	} else {
		icon = { themed: moduleIconName };
	}
	return { displayName: keyFileUnescape(displayName), icon };
}

// g_find_program_in_path over $PATH (GLib's fallback is /bin:/usr/bin)
export async function findProgramInPath(program: string, path: string | undefined, isExecutable: (file: string) => Promise<boolean>): Promise<boolean> {
	if (program.includes('/')) return isExecutable(program);
	for (const dir of (path ?? '/bin:/usr/bin').split(':')) {
		const file = (dir || '.').replace(/\/$/, '') + '/' + program;
		if (await isExecutable(file)) return true;
	}
	return false;
}

// libxfce4ui xfce_dialog_show_help_with_version: MANUAL_WEBSITE redirect
// for the "xfce4-panel" component (panel_utils_show_help)
export function panelHelpUri(page: string, version: string, locale: string): string {
	return 'https://docs.xfce.org/help.php?version=' + version + '&locale=' + locale + '&component=xfce4-panel&page=' + page;
}
