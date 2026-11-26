// xfce4-appfinder src/appfinder-preferences.c and appfinder-preferences.glade, 1ce6be94.
// GtkBuilder widgets translated to vgtk; property and action I/O stays in the worker.
// Transient WM mounting uses the native view context; mnemonic and help dialog parity remain pending.
import {
	GtkDialog, GtkBox, GtkFrame, GtkNotebook, GtkCheckButton, GtkComboBoxText,
	GtkLabel, GtkButton, GtkEntry, GtkGrid, GtkScrolledWindow, GtkListStore, GtkImage,
	GtkTreeView, GtkTreeViewColumn, type ViewContext, type GtkWidget,
} from '../../vgtk';
import { defaults, type Preferences, type Preference } from './appfinder-preferences';

interface ActionState { id: number; type: number; name: string; pattern: string; command: string; save: boolean }
export interface PreferencesState { settings: Preferences; actions: ActionState[] }

const box = (orientation: 'horizontal' | 'vertical', spacing = 6) => new GtkBox({ orientation, spacing, visible: true });
const label = (text: string) => new GtkLabel({ label: text, xalign: 0, visible: true });
const button = (text: string, clicked: () => void) => {
	const widget = new GtkButton({ label: text, visible: true });
	widget.connect('clicked', clicked);
	return widget;
};

export class AppfinderPreferencesView {
	private readonly dialog = new GtkDialog({ title: 'Application Finder', 'default-width': 385, 'default-height': 425, visible: true });
	private readonly notebook = new GtkNotebook({ visible: true });
	private readonly controls = new Map<Preference, GtkCheckButton | GtkComboBoxText>();
	private readonly actionStore = new GtkListStore(['number', 'string', 'string']);
	private readonly actionView = new GtkTreeView({ model: this.actionStore, 'headers-visible': true, 'selection-mode': 'browse', visible: true });
	private readonly type = new GtkComboBoxText({ active: 0, visible: true });
	private readonly name = new GtkEntry({ visible: true });
	private readonly pattern = new GtkEntry({ visible: true });
	private readonly command = new GtkEntry({ visible: true });
	private readonly save = new GtkCheckButton({ label: 'Save match in command history', visible: true });
	private readonly remove: GtkButton;
	private selected?: number;
	private readonly buttonIcons = new Map<GtkImage, string>();
	private state: PreferencesState = { settings: { ...defaults }, actions: [] };
	private sync = false;
	private confirmation?: GtkDialog;
	private disposed = false;

	constructor(private readonly context: ViewContext, private readonly onClose: () => void) {
		const content = this.dialog.getContentArea();
		content.element.style.padding = '6px';
		content.packStart(this.notebook, true, true);
		const general = box('vertical', 18);
		general.element.style.padding = '12px';
		this.notebook.appendPage(general, 'General');
		const behaviour = this.frame(general, 'Behaviour');
		behaviour.packStart(this.check('/remember-category', 'Remember last selected category'), true, true);
		behaviour.packStart(this.check('/always-center', 'Always center the window'), true, true);
		behaviour.packStart(this.check('/close-on-focus-lost', 'Close window when focus is lost'), true, true);
		behaviour.packStart(this.check('/enable-service', 'Keep running instance in the background'), true, true);
		behaviour.packStart(this.check('/single-window', 'Single window'), true, true);
		behaviour.packStart(this.check('/sort-by-frecency', 'Sort recently used items first'), true, true);
		behaviour.packStart(this.check('/single-click-execute', 'Single-click selects and launches items'), true, true);
		const appearance = this.frame(general, 'Appearance');
		const appearanceTable = new GtkGrid({ 'row-spacing': 6, 'column-spacing': 12, visible: true });
		appearance.add(appearanceTable);
		appearanceTable.attach(this.check('/icon-view', 'View items as icons'), 0, 0, 2);
		appearanceTable.attach(this.check('/text-beside-icons', 'Text beside icons'), 0, 1, 2);
		appearanceTable.attach(label('Item icon size:'), 0, 2);
		appearanceTable.attach(this.combo('/item-icon-size'), 1, 2);
		appearanceTable.attach(this.check('/hide-category-pane', 'Hide category pane'), 0, 3, 2);
		appearanceTable.attach(label('Category icon size:'), 0, 4);
		appearanceTable.attach(this.combo('/category-icon-size'), 1, 4);
		appearanceTable.attach(this.check('/hide-window-decorations', 'Hide window decorations'), 0, 5, 2);
		appearanceTable.attach(this.check('/generic-names', 'Show generic application names'), 0, 6, 2);
		const history = this.frame(general, 'History');
		history.packStart(this.iconButton('Clear Custom Command History', 'edit-clear-symbolic', () => this.confirm('Are you sure you want to clear the command history?', () => context.send('clear-history'), 'This will permanently clear the custom command history.', 'Clear')), false, false);
		history.packStart(this.iconButton('Clear Recently Used Items History', 'edit-clear-symbolic', () => this.confirm('Are you sure you want to clear the recent items history?', () => context.send('clear-frecency'), 'This will permanently clear the recent items history.', 'Clear')), false, false);

		const actions = box('vertical');
		actions.element.style.padding = '12px';
		this.notebook.appendPage(actions, 'Custom Actions');
		actions.add(label('Custom actions are only available in collapsed mode.'));
		const scroll = new GtkScrolledWindow({ visible: true, 'shadow-type': 'etched-in', 'hscrollbar-policy': 'never' });
		this.actionView.appendColumn(new GtkTreeViewColumn({ title: 'Name', textColumn: 1, expand: true }));
		this.actionView.appendColumn(new GtkTreeViewColumn({ title: 'Pattern', textColumn: 2, expand: true }));
		scroll.add(this.actionView);
		const actionRow = box('horizontal');
		actions.packStart(actionRow, true, true);
		actionRow.packStart(scroll, true, true);
		this.actionView.connect('selection-changed', () => {
			if (this.sync) return;
			const path = this.actionView.getSelectedPaths()[0];
			const iter = path && this.actionStore.getIter(path);
			this.selectAction(iter ? this.actionStore.get<number>(iter, 0) : undefined);
		});
		const buttons = box('vertical');
		actionRow.packStart(buttons, false, false);
		const add = this.iconButton('', 'list-add-symbolic', () => context.send('action-add'));
		add.setProperty('tooltip-text', 'Add a new custom action.');
		buttons.add(add);
		this.remove = this.iconButton('', 'edit-delete-symbolic', () => {
			const id = this.selected;
			const action = this.state.actions.find(row => row.id === id);
			if (id === undefined || !action) return;
			this.confirm('Are you sure you want to delete action "' + (action.name || action.pattern) + '"?', () => {
				context.send('action-remove', { id, confirmed: true });
			}, 'The custom action will be deleted permanently.', 'Delete');
		});
		this.remove.setProperty('tooltip-text', 'Remove the currently selected action.');
		buttons.add(this.remove);
		const fields = new GtkGrid({ 'row-spacing': 6, 'column-spacing': 12, visible: true });
		actions.add(fields);
		this.type.appendText('Prefix');
		this.type.appendText('Regular Expression');
		for (const [index, [title, widget]] of ([
			['Name:', this.name], ['Type:', this.type], ['Pattern:', this.pattern], ['Command:', this.command],
		] as [string, GtkWidget][]).entries()) {
			fields.attach(label(title), 0, index);
			fields.attach(widget, 1, index);
		}
		fields.attach(this.save, 1, 4);
		this.type.connect('changed', () => this.edit('type', this.type.getProperty<number>('active')));
		this.name.connect('changed', () => this.edit('name', this.name.getText()));
		this.pattern.connect('changed', () => this.edit('pattern', this.pattern.getText()));
		this.command.connect('changed', () => this.edit('command', this.command.getText()));
		this.save.connect('toggled', () => this.edit('save', this.save.getActive()));
		this.setButtonIcon(this.dialog.addButton('Close', -7), 'Close', 'window-close-symbolic');
		this.setButtonIcon(this.dialog.addButton('Help', -11), 'Help', 'help-browser-symbolic');
		this.dialog.connect('response', (_, response) => {
			if (response === -11) context.send('preferences-help');
			else { this.dispose(); this.onClose(); }
		});
		this.selectAction(undefined);
		// A real native view uses the existing WM, not an in-app overlay.
		// Standalone widget tests still mount in their supplied root.
		if (context.mountTransient) context.mountTransient(this.dialog);
		else context.root.append(this.dialog.element);
		this.dialog.present();
	}

	private setButtonIcon(widget: GtkButton, text: string, icon: string): void {
		const row = box('horizontal', 6);
		const image = new GtkImage({ 'icon-name': icon, 'pixel-size': 16, visible: true });
		this.buttonIcons.set(image, icon);
		row.packStart(image);
		if (text) row.packStart(label(text));
		widget.add(row);
		if (text) widget.element.setAttribute('aria-label', text);
	}

	private iconButton(text: string, icon: string, clicked: () => void): GtkButton {
		const widget = button('', clicked);
		this.setButtonIcon(widget, text, icon);
		return widget;
	}

	updateIcons(icons: ReadonlyMap<string, string>): void {
		for (const [image, name] of this.buttonIcons) image.setFromFile(icons.get('chrome:' + name) ?? '');
	}

	private frame(parent: GtkBox, title: string): GtkBox {
		const frame = new GtkFrame({ label: title, 'shadow-type': 'none', visible: true });
		const content = box('vertical', 6);
		content.setProperty('margin-top', 6);
		content.setProperty('margin-start', 12);
		frame.add(content);
		parent.add(frame);
		return content;
	}
	private check(path: Preference, text: string): GtkCheckButton {
		const tips: Partial<Record<Preference, string>> = {
			'/always-center': 'Center the window on startup.',
			'/close-on-focus-lost': 'When the focus is lost to another window, appfinder should be closed.',
			'/enable-service': 'Instead of quitting the application when the last window is closed, keep a running instance to speed up opening new windows. You might want to disable this to reduce memory usage.',
			'/single-window': 'When an instance is running in the background, only open one window at a time.',
			'/sort-by-frecency': 'Order items, such that items that are most recently used are always on the top.',
			'/single-click-execute': 'Items are selected and launched with only a single-click.',
			'/hide-category-pane': 'Hide category panel and show all applications.',
			'/hide-window-decorations': 'Hide window decorations such as title bar and borders.',
		};
		const widget = new GtkCheckButton({ label: text, active: defaults[path], visible: true, 'tooltip-text': tips[path] });
		widget.connect('toggled', () => { if (!this.sync) this.context.send('setting', { path, value: widget.getActive() }); });
		this.controls.set(path, widget);
		return widget;
	}
	private combo(path: Preference): GtkComboBoxText {
		const widget = new GtkComboBoxText({ active: defaults[path], visible: true });
		const names = ['Very Small', 'Smaller', 'Small', 'Normal', 'Large', 'Larger', 'Very Large'];
		for (const [index, name] of names.entries()) widget.append(String(index), name);
		widget.connect('changed', () => { if (!this.sync) this.context.send('setting', { path, value: widget.getProperty<number>('active') }); });
		this.controls.set(path, widget);
		return widget;
	}
	private edit(field: string, value: string | number | boolean): void {
		if (!this.sync && this.selected !== undefined) this.context.send('action-edit', { id: this.selected, field, value });
	}
	selectAction(id: number | undefined): void {
		const oldSync = this.sync;
		this.sync = true;
		try {
			this.selected = id;
			const action = this.state.actions.find(row => row.id === id);
			const index = this.state.actions.findIndex(row => row.id === id);
			if (index >= 0) this.actionView.selectPath([index]);
			for (const widget of [this.type, this.name, this.pattern, this.command, this.save, this.remove]) widget.setSensitive(Boolean(action));
			this.type.setProperty('active', action?.type ?? 0);
			this.name.setText(action?.name ?? '');
			this.pattern.setText(action?.pattern ?? '');
			this.command.setText(action?.command ?? '');
			this.save.setActive(action?.save ?? false);
		} finally { this.sync = oldSync; }
	}
	update(state: PreferencesState): void {
		this.sync = true;
		try {
			for (const [path, widget] of this.controls) {
				if (widget instanceof GtkCheckButton) widget.setActive(Boolean(state.settings[path]));
				else widget.setProperty('active', Number(state.settings[path]));
			}
			this.controls.get('/single-window')?.setSensitive(state.settings['/enable-service']);
			this.controls.get('/text-beside-icons')?.setSensitive(state.settings['/icon-view']);
			this.controls.get('/category-icon-size')?.setSensitive(!state.settings['/hide-category-pane']);
			const old = this.state;
			this.state = state;
			if (JSON.stringify(old.actions.map(row => row.id)) !== JSON.stringify(state.actions.map(row => row.id))) {
				this.actionStore.clear();
				for (const action of state.actions) this.actionStore.append([action.id, action.name, action.pattern]);
			} else {
				for (const [i, iter] of this.actionStore.getRows().entries()) {
					this.actionStore.set(iter, 1, state.actions[i].name);
					this.actionStore.set(iter, 2, state.actions[i].pattern);
				}
			}
			// GTK_TREE_SELECTION_BROWSE selects the first action on initial
			// population and keeps a neighboring row when the selection is removed.
			const previousIndex = old.actions.findIndex(row => row.id === this.selected);
			const selected = state.actions.some(row => row.id === this.selected) ? this.selected :
				state.actions[Math.min(Math.max(previousIndex, 0), state.actions.length - 1)]?.id;
			this.selectAction(selected);
		} finally { this.sync = false; }
	}
	private confirm(text: string, action: () => void, detail?: string, verb = 'Confirm'): void {
		this.confirmation?.destroy();
		const dialog = new GtkDialog({ title: 'Application Finder', modal: true, visible: true });
		this.confirmation = dialog;
		dialog.getContentArea().add(label(text));
		if (detail) dialog.getContentArea().add(label(detail));
		dialog.addButton('Cancel', -6);
		dialog.addButton(verb, -5);
		dialog.connect('response', (_, response) => {
			if (response === -5) action();
			this.confirmation = undefined;
			dialog.destroy();
		});
		if (this.context.mountTransient) this.context.mountTransient(dialog);
		else this.context.root.append(dialog.element);
		dialog.present();
	}
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.confirmation?.destroy();
		this.dialog.destroy();
		this.actionStore.dispose();
	}
}
