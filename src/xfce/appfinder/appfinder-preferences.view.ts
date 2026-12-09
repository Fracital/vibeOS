// xfce4-appfinder src/appfinder-preferences.c and appfinder-preferences.glade, 1ce6be94.
// Copyright (C) 2011 Nick Schermer <nick@xfce.org>, GPL-2.0-or-later.
// The glade widget tree, the actions GtkListStore and GtkTreeSelection, and the
// xfconf_g_property_bind transfers. The view mirrors the xfconf values the C
// reads from the channel cache, so populate and binding setup stay
// synchronous as in C; every write goes to the worker.
// The message dialogs follow libxfce4ui 4.21.9 xfce_message_dialog_new_valist,
// xfce_dialog_confirm, xfce_dialog_show_error and xfce_dialog_show_help_with_version
// (LGPL-2.0-or-later). Every glade label and button with use_underline keeps
// its mnemonic; the mnemonic_widget targets match the glade file.
import {
	GtkDialog, GtkBox, GtkFrame, GtkNotebook, GtkCheckButton, GtkComboBoxText, GtkInfoBar,
	GtkLabel, GtkButton, GtkEntry, GtkGrid, GtkScrolledWindow, GtkListStore, GtkImage,
	GtkTreeView, GtkTreeViewColumn, type GtkWidget, type ViewContext, type TreeIter,
} from '../../vgtk';
import type { Variant } from '../../vgtk/platform';
import { actionFields, actionIds, boundSettings, gvalueTransform, type ActionField } from './appfinder-preferences';

export type PreferencesState =
	| { kind: 'open'; properties: Record<string, Variant> }
	| { kind: 'property'; path: string; value: Variant | null; self?: boolean; blocked?: boolean; fields?: Record<string, Variant | null> }
	| { kind: 'add'; id: number }
	| { kind: 'help'; uri: string }
	| { kind: 'help-error'; message: string }
	| { kind: 'icons'; results: { id: string; url?: string }[] };

type SettingBinding = typeof boundSettings[number];

// GtkTreeModel columns of the glade "actions-store".
const COLUMN_PATTERN = 0;
const COLUMN_UNIQUE_ID = 1;
const COLUMN_NAME = 2;

// GtkResponseType values used by the C and libxfce4ui.
const RESPONSE_CLOSE = -7;
const RESPONSE_YES = -8;
const RESPONSE_NO = -9;
const RESPONSE_HELP = -11;

const escapeMarkup = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&#39;').replace(/"/g, '&quot;');
const box = (orientation: 'horizontal' | 'vertical', spacing = 0) => new GtkBox({ orientation, spacing, visible: true });
const label = (text: string, target?: GtkWidget) => new GtkLabel({ label: text, 'use-underline': true, 'mnemonic-widget': target, xalign: 0, visible: true });
// The glade notebook tab labels "_General" and "Custom _Actions".
const tabLabel = (text: string) => new GtkLabel({ label: text, 'use-underline': true, visible: true });

interface MessageButton { label: string; response: number; icon?: string }

export class AppfinderPreferencesView {
	private readonly dialog = new GtkDialog({ title: 'Application Finder', 'default-width': 385, 'default-height': 425, 'icon-name': 'gtk-preferences', visible: true });
	private readonly notebook = new GtkNotebook({ visible: true, 'border-width': 6 });
	private readonly settings = new Map<string, { binding: SettingBinding; widget: GtkCheckButton | GtkComboBoxText }>();
	private readonly actionStore = new GtkListStore(['string', 'number', 'string']);
	private readonly actionView = new GtkTreeView({ model: this.actionStore, 'headers-visible': true, 'headers-clickable': false, 'rules-hint': true, 'enable-search': false, 'selection-mode': 'browse', visible: true });
	private readonly fields: Record<ActionField, GtkComboBoxText | GtkEntry | GtkCheckButton>;
	private readonly remove: GtkButton;
	private readonly xfconf = new Map<string, Variant>();
	private readonly icons = new Map<string, string>();
	private readonly images = new Map<GtkImage, string>();
	private readonly dialogs = new Set<GtkDialog>();
	// The action ID whose five fields are bound, as preferences->bindings.
	private bound?: number;
	// GtkTreeView cursor_node: set by clicks, keys and focus, not by select_iter.
	private cursor?: TreeIter;
	private sync = false;
	private quiet = false;
	private opened = false;
	private disposed = false;

	// toplevel: the dialog is the root of its own view (no transient parent),
	// as xfce_appfinder_preferences_show creates it.
	constructor(private readonly context: ViewContext, private readonly onClose: () => void, private readonly toplevel = false) {
		const content = this.dialog.getContentArea();
		content.setProperty('spacing', 2);
		Object.assign(this.notebook.element.style, { minWidth: '0', minHeight: '0' });
		content.packStart(this.notebook, true, true);
		Object.assign(this.dialog.getActionArea().element.style, { padding: '6px 10px 10px 10px', boxSizing: 'border-box' });

		const general = box('vertical', 18);
		general.setBorderWidth(12);
		Object.assign(general.element.style, { minWidth: '0', minHeight: '0', overflowY: 'auto', boxSizing: 'border-box' });
		this.notebook.appendPage(general, tabLabel('_General'));
		const behaviour = this.frame(general, 'Behaviour');
		const checks = new Map<string, GtkCheckButton>();
		const check = (binding: SettingBinding, text: string, tooltip?: string) => {
			const widget = new GtkCheckButton({ label: text, 'use-underline': true, active: binding.initial, visible: true, 'tooltip-text': tooltip });
			this.bindSetting(binding, widget);
			checks.set(binding.widget, widget);
			return widget;
		};
		const setting = (widget: string) => boundSettings.find(binding => binding.widget === widget)!;
		const behaviourBox = box('vertical', 6);
		behaviour.add(behaviourBox);
		behaviourBox.packStart(check(setting('remember-category'), 'Remember last _selected category'), true, true);
		behaviourBox.packStart(check(setting('always-center'), 'Always c_enter the window', 'Center the window on startup.'), true, true);
		behaviourBox.packStart(check(setting('close-on-focus-lost'), 'Close window when _focus is lost', 'When the focus is lost to another window, appfinder should be closed.'), true, true);
		behaviourBox.packStart(check(setting('enable-service'), 'Keep running _instance in the background', 'Instead of quitting the application when the last window is closed, keep a running instance to speed up opening new windows. You might want to disable this to reduce memory usage.'), true, true);
		behaviourBox.packStart(check(setting('single-window'), 'Single window', 'When an instance is running in the background, only open one window at a time.'), true, true);
		behaviourBox.packStart(check(setting('sort-by-frecency'), 'Sort recently used items first', 'Order items, such that items that are most recently used are always on the top.'), true, true);
		behaviourBox.packStart(check(setting('single-click-execute'), 'Single-click selects and launches items', 'Items are selected and launched with only a single-click.'), true, true);

		const appearance = this.frame(general, 'Appearance');
		const table2 = new GtkGrid({ 'row-spacing': 6, 'column-spacing': 12, visible: true });
		Object.assign(table2.element.style, { gridTemplateColumns: 'auto minmax(0, 1fr)', minWidth: '0', maxWidth: '100%' });
		appearance.add(table2);
		table2.attach(check(setting('icon-view'), '_View items as icons'), 0, 0, 2);
		table2.attach(check(setting('text-beside-icons'), 'Text besi_de icons'), 0, 1, 2);
		const itemIconSize = this.combo(setting('item-icon-size'));
		table2.attach(label('Ite_m icon size:', itemIconSize), 0, 2);
		table2.attach(itemIconSize, 1, 2);
		table2.attach(check(setting('hide-category-pane'), 'Hide category pane', 'Hide category panel and show all applications.'), 0, 3, 2);
		const categoryIconSize = this.combo(setting('category-icon-size'));
		table2.attach(label('Categ_ory icon size:', categoryIconSize), 0, 4);
		table2.attach(categoryIconSize, 1, 4);
		table2.attach(check(setting('hide-window-decorations'), 'Hide window decorations', 'Hide window decorations such as title bar and borders.'), 0, 5, 2);
		table2.attach(check(setting('generic-names'), 'Show generic application _names'), 0, 6, 2);

		// xfce_appfinder_preferences_clear_command_history / _clear_frecency_history
		const history = this.frame(general, 'History');
		const historyBox = box('vertical', 6);
		history.add(historyBox);
		const clear = (text: string, secondary: string, primary: string, message: string) => {
			const widget = this.imageButton(text, 'edit-clear-symbolic');
			widget.setProperty('halign', 'start');
			widget.connect('clicked', () => this.confirm('edit-clear-symbolic', 'C_lear', secondary, primary, () => context.send(message)));
			historyBox.add(widget);
		};
		clear('C_lear Custom Command History', 'This will permanently clear the custom command history.', 'Are you sure you want to clear the command history?', 'clear-history');
		clear('Clear _Recently Used Items History', 'This will permanently clear the recent items history.', 'Are you sure you want to clear the recent items history?', 'clear-frecency');

		const actions = box('vertical', 6);
		actions.setBorderWidth(12);
		Object.assign(actions.element.style, { minWidth: '0', minHeight: '0', overflowY: 'auto', boxSizing: 'border-box' });
		this.notebook.appendPage(actions, tabLabel('Custom _Actions'));
		const infobar = new GtkInfoBar({ visible: true });
		const info = new GtkLabel({ visible: true, wrap: true });
		info.setMarkup('Custom actions are only available in collapsed mode.');
		infobar.getContentArea().packStart(info, true, true);
		actions.packStart(infobar, false, true);
		const hbox1 = box('horizontal', 6);
		actions.packStart(hbox1, true, true);
		const scroll = new GtkScrolledWindow({ visible: true, 'shadow-type': 'etched-in' });
		this.actionView.appendColumn(new GtkTreeViewColumn({ title: 'Name', textColumn: COLUMN_NAME, resizable: true }));
		this.actionView.appendColumn(new GtkTreeViewColumn({ title: 'Pattern', textColumn: COLUMN_PATTERN, resizable: true }));
		scroll.add(this.actionView);
		hbox1.packStart(scroll, true, true);
		const vbox2 = box('vertical', 6);
		vbox2.setProperty('valign', 'start');
		hbox1.packStart(vbox2, false, true);
		const add = this.imageButton('', 'list-add-symbolic');
		add.setProperty('tooltip-text', 'Add a new custom action.');
		add.connect('clicked', () => context.send('action-add'));
		vbox2.packStart(add, true, true);
		this.remove = this.imageButton('', 'edit-delete-symbolic');
		this.remove.setProperty('tooltip-text', 'Remove the currently selected action.');
		this.remove.connect('clicked', () => this.actionRemove());
		vbox2.packStart(this.remove, true, true);

		const type = new GtkComboBoxText({ visible: true, hexpand: true });
		Object.assign(type.element.style, { minWidth: '0', maxWidth: '100%', width: '100%', boxSizing: 'border-box' });
		type.appendText('Prefix');
		type.appendText('Regular Expression');
		const actionEntry = (extra: Record<string, unknown> = {}) => {
			const e = new GtkEntry({ visible: true, hexpand: true, ...extra });
			Object.assign(e.element.style, { minWidth: '0', maxWidth: '100%', width: '100%', boxSizing: 'border-box' });
			Object.assign(e.input.style, { minWidth: '0', width: '100%' });
			return e;
		};
		this.fields = {
			type,
			name: actionEntry(),
			pattern: actionEntry(),
			command: actionEntry({ 'tooltip-text': 'If the type is set to prefix, %s will be replaced with the string after the pattern, %S with the complete entry text. For regular expressions you can use \\0 and \\<num>.' }),
			save: new GtkCheckButton({ label: '_Save match in command history', 'use-underline': true, visible: true }),
		};
		const table1 = new GtkGrid({ 'row-spacing': 6, 'column-spacing': 12, visible: true });
		Object.assign(table1.element.style, { gridTemplateColumns: 'auto minmax(0, 1fr)', width: '100%', minWidth: '0', maxWidth: '100%', boxSizing: 'border-box' });
		actions.packStart(table1, false, true);
		table1.attach(label('_Name:', this.fields.name), 0, 0);
		table1.attach(this.fields.name, 1, 0);
		table1.attach(label('_Type:'), 0, 1);
		table1.attach(this.fields.type, 1, 1);
		table1.attach(label('Patte_rn:', this.fields.pattern), 0, 2);
		table1.attach(this.fields.pattern, 1, 2);
		table1.attach(label('Co_mmand:', this.fields.command), 0, 3);
		table1.attach(this.fields.command, 1, 3);
		table1.attach(this.fields.save, 1, 4);
		type.connect('changed', () => this.fieldEdited('type', type.getProperty<number>('active')));
		for (const field of ['name', 'pattern', 'command'] as const) {
			const entry = this.fields[field] as GtkEntry;
			entry.connect('changed', () => this.fieldEdited(field, entry.getText()));
		}
		const save = this.fields.save as GtkCheckButton;
		save.connect('toggled', () => this.fieldEdited('save', save.getActive()));

		this.actionView.connect('selection-changed', () => { if (!this.quiet) this.selectionChanged(); });
		// gtk_tree_view_grab_focus runs focus_to_cursor; a click or a cursor
		// key then moves cursor_node to the selected row.
		this.actionView.element.addEventListener('focus', () => this.focusToCursor());
		this.actionView.element.addEventListener('click', () => { this.cursor = this.selectedIter(); });
		this.actionView.element.addEventListener('keydown', event => {
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') this.cursor = this.selectedIter();
		});

		// glade action-widgets: button-close is response 0, button-help -11.
		const close = this.dialog.addButton('_Close', 0);
		close.setProperty('image', this.image('window-close-symbolic', 16));
		const help = this.dialog.addButton('_Help', RESPONSE_HELP);
		help.setProperty('image', this.image('help-browser-symbolic', 16));
		this.dialog.connect('response', (_, response: number) => this.response(response));
	}

	// Returns the box standing in for the GtkAlignment (top_padding 6,
	// left_padding 12) that holds each frame's child.
	private frame(parent: GtkBox, title: string): GtkBox {
		const frame = new GtkFrame({ 'shadow-type': 'none', 'label-xalign': 0, visible: true });
		const heading = new GtkLabel({ visible: true });
		heading.setMarkup('<b>' + escapeMarkup(title) + '</b>');
		frame.setLabelWidget(heading);
		parent.packStart(frame, false, true);
		const inner = box('vertical');
		inner.setProperty('margin-top', 6);
		inner.setProperty('margin-start', 12);
		frame.add(inner);
		return inner;
	}

	private image(icon: string, size: number): GtkImage {
		const image = new GtkImage({ 'icon-name': icon, 'pixel-size': size, visible: true });
		this.images.set(image, icon + '@' + size);
		const url = this.icons.get(icon + '@' + size);
		if (url) image.setFromFile(url);
		return image;
	}

	private imageButton(text: string, icon: string): GtkButton {
		const widget = new GtkButton({ label: text, 'use-underline': true, visible: true });
		if (text) widget.setProperty('image', this.image(icon, 16));
		else widget.add(this.image(icon, 16));
		return widget;
	}

	private combo(binding: SettingBinding): GtkComboBoxText {
		const widget = new GtkComboBoxText({ visible: true });
		for (const name of ['Very Small', 'Smaller', 'Small', 'Normal', 'Large', 'Larger', 'Very Large']) widget.appendText(name);
		widget.setProperty('active', binding.initial);
		this.bindSetting(binding, widget);
		return widget;
	}

	// Main window chrome icons arrive as 'chrome:<name>' at 16 px.
	updateIcons(icons: ReadonlyMap<string, string>): void {
		for (const [id, url] of icons) if (id.startsWith('chrome:')) this.icons.set(id.slice(7) + '@16', url);
		this.applyIcons();
	}

	private applyIcons(): void {
		for (const [image, key] of this.images) {
			const url = this.icons.get(key);
			if (url) image.setFromFile(url);
		}
	}

	private requestIcons(keys: string[]): void {
		const missing = keys.filter(key => !this.icons.has(key));
		if (missing.length) this.context.send('preferences-icons', { icons: missing });
	}

	// xfconf_g_property_bind for a dialog setting: the widget writes on
	// toggled/changed unless the binding itself is updating it.
	private bindSetting(binding: SettingBinding, widget: GtkCheckButton | GtkComboBoxText): void {
		this.settings.set(binding.path, { binding, widget });
		const changed = () => {
			this.sensitivity();
			if (this.sync || !this.opened) return;
			const value = widget instanceof GtkCheckButton ? widget.getActive() : widget.getProperty<number>('active') >>> 0;
			this.context.send('setting', { path: binding.path, value });
		};
		widget.connect(widget instanceof GtkCheckButton ? 'toggled' : 'changed', changed);
	}

	// xfce_appfinder_preferences_{single_window,beside,hide_category}_sensitive
	private sensitivity(): void {
		const active = (widget: string) => (this.settings.get(boundSettings.find(binding => binding.widget === widget)!.path)?.widget as GtkCheckButton | undefined)?.getActive() ?? false;
		const set = (widget: string, sensitive: boolean) => this.settings.get(boundSettings.find(binding => binding.widget === widget)!.path)?.widget.setSensitive(sensitive);
		set('single-window', active('enable-service'));
		set('text-beside-icons', active('icon-view'));
		set('category-icon-size', !active('hide-category-pane'));
	}

	// xfconf_g_property_channel_notify: a removed property resets the
	// GObject property to its pspec default (FALSE, -1 or ""), and a value
	// g_value_transform cannot convert leaves the widget unchanged.
	private transfer(widget: GtkCheckButton | GtkComboBoxText | GtkEntry, value: Variant | null | undefined): void {
		if (value === undefined) return;
		const target = widget instanceof GtkCheckButton ? 'b' : widget instanceof GtkEntry ? 's' : 'i';
		const converted = value === null ? (target === 'b' ? false : target === 's' ? '' : -1) : gvalueTransform(value, target);
		if (converted === undefined) return;
		const old = this.sync;
		this.sync = true;
		try {
			if (widget instanceof GtkCheckButton) widget.setActive(converted as boolean);
			else if (widget instanceof GtkEntry) widget.setText(converted as string);
			else {
				// gtk_combo_box_set_active rejects < -1 and shows no row past the model.
				const index = converted as number;
				if (index >= -1) widget.setProperty('active', index < widget.select.options.length ? index : -1);
			}
		} finally { this.sync = old; }
	}

	update(message: PreferencesState): void {
		if (this.disposed) return;
		if (!this.opened && message.kind !== 'open') {
			// A forwarded change raced the close; never show a dialog without its snapshot.
			this.dispose();
			this.onClose();
			return;
		}
		switch (message.kind) {
			case 'open':
				if (this.opened) {
					this.dialog.present();
					return;
				}
				this.init(message.properties);
				return;
			case 'property':
				this.propertyChanged(message);
				return;
			case 'add':
				this.actionAdded(message.id);
				return;
			case 'help':
				this.showHelp(message.uri);
				return;
			case 'help-error':
				this.messageDialog(null, 'dialog-error', 'Failed to open web browser for online documentation', message.message,
					[{ icon: 'window-close-symbolic', label: 'Close', response: RESPONSE_CLOSE }], () => {});
				return;
			case 'icons':
				for (const result of message.results) if (result.url) this.icons.set(result.id, result.url);
				this.applyIcons();
				return;
		}
	}

	// xfce_appfinder_preferences_init after gtk_builder_add_from_resource.
	private init(properties: Record<string, Variant>): void {
		this.opened = true;
		for (const [path, value] of Object.entries(properties)) this.xfconf.set(path, value);
		this.sync = true;
		try {
			for (const { binding, widget } of this.settings.values()) this.transfer(widget, this.xfconf.get(binding.path));
		} finally { this.sync = false; }
		this.sensitivity();
		this.quiet = true;
		try {
			this.actionPopulate();
			// gtk_tree_selection_select_path (first), connected after populate.
			const first = this.actionStore.getIter([0]);
			if (first) this.actionView.selectPath([0]);
			this.quiet = false;
			if (first) this.selectionChanged();
		} finally { this.quiet = false; }
		// xfce_appfinder_preferences_show: the main window's keep_open is in
		// effect before the dialog takes focus, so present after the owner
		// has recorded this view.
		if (this.context.mountTransient && !this.toplevel) this.context.mountTransient(this.dialog);
		else this.context.root.append(this.dialog.element);
		// The worker looks up the button icons in the process's icon theme.
		this.requestIcons([...new Set(this.images.values())]);
		this.dialog.present();
	}

	// xfce_appfinder_preferences_response
	private response(response: number): void {
		if (response === RESPONSE_HELP) {
			this.context.send('preferences-help');
			return;
		}
		this.dispose();
		this.onClose();
	}

	private selectedIter(): TreeIter | undefined {
		const path = this.actionView.getSelectedPaths()[0];
		return path && this.actionStore.getIter(path);
	}

	private select(iter: TreeIter | undefined): void {
		const old = this.quiet;
		this.quiet = true;
		try {
			if (iter) this.actionView.selectPath(this.actionStore.getPath(iter));
			else this.actionView.unselectAll();
		} finally { this.quiet = old; }
	}

	// gtk_tree_view_focus_to_cursor: no cursor yet takes the selected row,
	// else the first row, with CLEAR_AND_SELECT in browse mode.
	private focusToCursor(): void {
		if (this.cursor && this.actionStore.has(this.cursor)) return;
		const target = this.selectedIter() ?? this.actionStore.getIter([0]);
		if (!target) return;
		this.cursor = target;
		if (this.selectedIter() !== target) {
			this.select(target);
			this.selectionChanged();
		}
	}

	// gtk_list_store_remove under gtk_tree_view_row_deleted: a deleted cursor
	// row moves the cursor to the next row, else the previous one, and
	// selects it; a deleted selected row without the cursor clears the selection.
	private removeRow(iter: TreeIter): void {
		const before = this.selectedIter();
		const rows = this.actionStore.getRows();
		const index = rows.indexOf(iter);
		const cursorDeleted = this.cursor === iter;
		const next = cursorDeleted ? rows[index + 1] ?? rows[index - 1] : undefined;
		this.quiet = true;
		try {
			this.actionStore.remove(iter);
			if (cursorDeleted) {
				this.cursor = next;
				this.select(next);
			} else if (before === iter) this.select(undefined);
		} finally { this.quiet = false; }
		if (this.selectedIter() !== before) this.selectionChanged();
	}

	private storeIds(): number[] {
		return this.actionStore.getRows().map(iter => this.actionStore.get<number>(iter, COLUMN_UNIQUE_ID));
	}

	// xfce_appfinder_preferences_action_save: the worker blocks this dialog's
	// property watch around the write, so the mirror is updated here.
	private actionSave(): number[] {
		const ids = this.storeIds();
		this.xfconf.set('/actions', { signature: 'av', value: ids.map(id => ({ signature: 'i', value: id })) });
		return ids;
	}

	private forgetAction(id: number): void {
		for (const path of [...this.xfconf.keys()]) if (path.startsWith('/actions/action-' + id + '/')) this.xfconf.delete(path);
	}

	// xfce_appfinder_preferences_action_add after the worker picked the ID and
	// reset its properties.
	private actionAdded(id: number): void {
		this.forgetAction(id);
		const iter = this.actionStore.append([null, id, null]);
		const before = this.selectedIter();
		this.select(iter);
		if (before !== iter) this.selectionChanged();
		this.context.send('action-save', { ids: this.actionSave() });
	}

	// xfce_appfinder_preferences_action_remove
	private actionRemove(): void {
		const iter = this.selectedIter();
		if (!iter) return;
		const pattern = this.actionStore.get<string | null>(iter, COLUMN_PATTERN);
		const id = this.actionStore.get<number>(iter, COLUMN_UNIQUE_ID);
		const name = this.actionStore.get<string | null>(iter, COLUMN_NAME);
		// printf of a NULL %s prints "(null)" in glibc and musl.
		const subject = name ? name : pattern ?? '(null)';
		this.confirm('edit-delete-symbolic', '_Delete', 'The custom action will be deleted permanently.',
			'Are you sure you want to delete action "' + subject + '"?', () => {
				if (!this.actionStore.has(iter)) return;
				this.removeRow(iter);
				this.forgetAction(id);
				this.context.send('action-remove', { id, ids: this.actionSave() });
			});
	}

	// xfce_appfinder_preferences_action_populate
	private actionPopulate(): void {
		const before = this.selectedIter();
		const restoreId = before ? this.actionStore.get<number>(before, COLUMN_UNIQUE_ID) : -1;
		const old = this.quiet;
		this.quiet = true;
		let restored: TreeIter | undefined;
		try {
			// gtk_list_store_clear deletes from the front, so a cursor row walks
			// off the end and the cursor ends unset.
			this.select(undefined);
			this.cursor = undefined;
			this.actionStore.clear();
			for (const id of actionIds(this.xfconf.get('/actions'))) {
				const iter = this.actionStore.append([this.xfconfString('/actions/action-' + id + '/pattern'), id, this.xfconfString('/actions/action-' + id + '/name')]);
				if (restoreId === id) restored = iter;
			}
			if (restored) this.select(restored);
		} finally { this.quiet = old; }
		if (!old && (before || restored)) this.selectionChanged();
	}

	// xfconf_channel_get_string accepts only G_TYPE_STRING.
	private xfconfString(path: string): string | null {
		const value = this.xfconf.get(path);
		return value?.signature === 's' && typeof value.value === 'string' ? value.value : null;
	}

	// xfce_appfinder_preferences_selection_changed
	private selectionChanged(): void {
		this.bound = undefined;
		const iter = this.selectedIter();
		const id = iter ? this.actionStore.get<number>(iter, COLUMN_UNIQUE_ID) : -1;
		const old = this.sync;
		this.sync = true;
		try {
			for (const { field } of actionFields) {
				const widget = this.fields[field];
				widget.setSensitive(id !== -1);
				if (widget instanceof GtkEntry) widget.setText('');
				else if (widget instanceof GtkComboBoxText) widget.setProperty('active', 0);
				else widget.setActive(false);
				if (id > -1) this.transfer(widget, this.xfconf.get('/actions/action-' + id + '/' + field));
			}
		} finally { this.sync = old; }
		if (id > -1) this.bound = id;
		this.remove.setSensitive(id !== -1);
	}

	// xfconf_g_property_object_notify for the bound action fields.
	private fieldEdited(field: ActionField, value: string | number | boolean): void {
		if (this.sync || this.bound === undefined) return;
		const type = actionFields.find(entry => entry.field === field)!.type;
		this.xfconf.set('/actions/action-' + this.bound + '/' + field, { signature: type, value });
		this.context.send('action-edit', { id: this.bound, field, value });
	}

	// Channel "property-changed": bindings first, then the dialog's
	// property watch (xfce_appfinder_preferences_action_changed).
	private propertyChanged(message: Extract<PreferencesState, { kind: 'property' }>): void {
		for (const [path, value] of Object.entries(message.fields ?? {})) {
			if (value) this.xfconf.set(path, value);
			else this.xfconf.delete(path);
		}
		const { path, value } = message;
		if (value) this.xfconf.set(path, value);
		else this.xfconf.delete(path);
		if (message.blocked) return;
		if (!message.self) {
			const setting = this.settings.get(path);
			if (setting) this.transfer(setting.widget, value);
			if (this.bound !== undefined) {
				const field = actionFields.find(entry => path === '/actions/action-' + this.bound + '/' + entry.field);
				if (field) this.transfer(this.fields[field.field], value);
			}
		}
		if (path === '/actions') {
			this.actionPopulate();
			return;
		}
		// sscanf "/actions/action-%d%n" then an exact "/pattern" or "/name".
		const match = /^\/actions\/action-[ \t\n\v\f\r]*([+-]?[0-9]+)/.exec(path);
		if (!match || value?.signature !== 's' || typeof value.value !== 'string') return;
		const rest = path.slice(match[0].length);
		const column = rest === '/pattern' ? COLUMN_PATTERN : rest === '/name' ? COLUMN_NAME : undefined;
		if (column === undefined) return;
		const id = Number(match[1]) | 0;
		const iter = this.actionStore.getRows().find(row => this.actionStore.get<number>(row, COLUMN_UNIQUE_ID) === id);
		if (iter) this.actionStore.set(iter, column, value.value);
	}

	// Kept for the main view's 'action-added' route; the worker now answers
	// action-add with an 'add' update instead.
	selectAction(id: number | undefined): void {
		const iter = this.actionStore.getRows().find(row => this.actionStore.get<number>(row, COLUMN_UNIQUE_ID) === id);
		if (iter && iter !== this.selectedIter()) {
			this.select(iter);
			this.selectionChanged();
		}
	}

	// libxfce4ui xfce_message_dialog_new_valist with gtk_dialog_run: a
	// modal message dialog transient for the preferences dialog.
	private messageDialog(title: string | null, icon: string, primary: string, secondary: string | null,
		buttons: MessageButton[], done: (response: number) => void, extra?: (dialog: GtkDialog) => void): GtkDialog {
		const dialog = new GtkDialog({ title: title ?? '', modal: true, resizable: false, 'default-width': 420, 'icon-name': icon, 'transient-for': this.dialog, visible: true });
		Object.assign(dialog.getActionArea().element.style, { padding: '6px 10px 10px 10px', boxSizing: 'border-box' });
		this.dialogs.add(dialog);
		const row = box('horizontal');
		row.setProperty('halign', 'start');
		row.setProperty('margin-end', 6);
		const image = this.image(icon, 48);
		image.setProperty('margin-start', 24);
		image.setProperty('margin-end', 24);
		row.packStart(image, false, true);
		const labels = box('vertical', 6);
		row.packStart(labels, true, true);
		const first = new GtkLabel({ visible: true, xalign: 0, vexpand: true, valign: 'end', wrap: true, 'max-width-chars': 50 });
		first.setMarkup("<span weight='bold' size='large'>" + escapeMarkup(primary) + '</span>');
		labels.add(first);
		if (secondary !== null) labels.add(new GtkLabel({ label: secondary, visible: true, xalign: 0, vexpand: true, valign: 'start', wrap: true, 'max-width-chars': 70 }));
		dialog.getContentArea().packStart(row, true, true);
		dialog.getActionArea().setLayout('expand');
		dialog.getActionArea().setProperty('homogeneous', true);
		for (const button of buttons) {
			const widget = dialog.addButton(button.label, button.response);
			if (button.icon) widget.setProperty('image', this.image(button.icon, 16));
		}
		extra?.(dialog);
		this.requestIcons([icon + '@48']);
		dialog.connect('response', (_, response: number) => {
			if (!this.dialogs.delete(dialog)) return;
			dialog.destroy();
			done(response);
		});
		if (this.context.mountTransient) this.context.mountTransient(dialog);
		else this.context.root.append(dialog.element);
		dialog.present();
		return dialog;
	}

	// xfce_dialog_confirm: a Cancel stock button (GTK_RESPONSE_NO) and a
	// mixed confirm button (GTK_RESPONSE_YES).
	private confirm(icon: string, confirmLabel: string, secondary: string, primary: string, action: () => void): void {
		this.messageDialog(null, 'dialog-question', primary, secondary,
			[{ label: 'Cancel', response: RESPONSE_NO }, { icon, label: confirmLabel, response: RESPONSE_YES }],
			response => { if (response === RESPONSE_YES) action(); });
	}

	// xfce_dialog_show_help_with_version when help.rc has no auto-online.
	// g_get_application_name equals the prgname here, so the primary text
	// carries no application name.
	private showHelp(uri: string): void {
		this.messageDialog('Read the manual', 'dialog-question', 'Do you want to read the manual online?',
			'You will be redirected to the documentation website where the help pages are maintained and translated.',
			[{ label: '_Cancel', response: RESPONSE_NO }, { label: '_Read Online', response: RESPONSE_YES }],
			response => {
				if (response === RESPONSE_YES) this.context.send('preferences-help-open', { uri });
				else this.context.send('preferences-help-auto', { active: false });
			},
			dialog => {
				const auto = new GtkCheckButton({ label: '_Always go directly to the online documentation', 'use-underline': true, visible: true, halign: 'end', 'margin-start': 6, 'margin-end': 6, hexpand: true });
				auto.connect('toggled', () => this.context.send('preferences-help-auto', { active: auto.getActive() }));
				dialog.getContentArea().packEnd(auto, false, true);
				dialog.setDefaultResponse(RESPONSE_YES);
			});
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		for (const dialog of this.dialogs) dialog.destroy();
		this.dialogs.clear();
		this.dialog.destroy();
		this.actionStore.dispose();
	}
}
