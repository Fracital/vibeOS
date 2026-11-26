// xfce4-appfinder src/appfinder-window.c, 1ce6be94d8bc0abdd8fd565a55133a1be90496b8.
// View-side widget construction, keyboard input and menus. Model, launching and
// persistence live in appfinder.worker.ts. GTK cell layout, completion and WM
// gaps are recorded in the shared vgtk API requests; no independent toolkit.

import {
	GtkWindow, GtkBox, GtkEntry, GtkEntryCompletion, GtkImage, GtkPaned,
	GtkScrolledWindow, GtkTreeView, GtkTreeViewColumn, GtkIconView, GtkListStore,
	GtkButton, GtkLabel, GtkMenu, GtkMenuItem, GtkImageMenuItem, GtkSeparator, GtkDialog,
	type ViewContext, type ViewProgram, type ProgramMessage, type TreePath, type TreeIter,
} from '../../vgtk';
import { defaults, iconSizes, type Preferences, type Preference } from './appfinder-preferences';
import { AppfinderPreferencesView, type PreferencesState } from './appfinder-preferences.view';
import { syncRows, itemAbstract } from './appfinder-row-model';

interface Row {
	id: string;
	title: string;
	comment: string;
	command: string;
	uri: string;
	tooltip: string;
	favorite: boolean;
	desktop: boolean;
	actions: { id: string; name: string }[];
	iconName: string;
	local: boolean;
	canRevert: boolean;
}
interface CategoryRow { id: string; name: string; iconName?: string }
interface State {
	generation: number;
	applicationsDirectory: string;
	expanded: boolean;
	text: string;
	selected?: string;
	category: string;
	canLaunch: boolean;
	settings: Preferences;
	categories: (CategoryRow | null)[];
	rows: Row[];
	imageIcon: string;
	imageSize?: number;
}
interface IconBatch { generation: number; results: { id: string; url?: string }[] }

const box = (orientation: 'horizontal' | 'vertical', spacing = 0) => new GtkBox({ orientation, spacing, visible: true });
const scroll = () => new GtkScrolledWindow({ 'hscrollbar-policy': 'never', 'vscrollbar-policy': 'automatic', 'shadow-type': 'etched-in', visible: true });
const label = (text: string) => new GtkLabel({ label: text, visible: true, xalign: 0 });

export function createView(context: ViewContext): ViewProgram {
	return new AppfinderView(context);
}

class AppfinderView implements ViewProgram {
	private readonly window = new GtkWindow({ title: 'Application Finder', visible: false });
	private readonly vbox = box('vertical', 6);
	private readonly image = new GtkImage({ 'pixel-size': 32, visible: true });
	private readonly entry = new GtkEntry({ hexpand: true, valign: 'center', visible: true });
	private readonly completion = new GtkEntryCompletion({ 'text-column': 0, 'inline-completion': true, 'popup-completion': true });
	private readonly completionModel = new GtkListStore(['string']);
	private readonly pane = new GtkPaned({ orientation: 'horizontal', position: 180, visible: true });
	private readonly categoryScroll = scroll();
	private readonly viewScroll = scroll();
	private readonly categoryModel = new GtkListStore(['string', 'string', 'string']);
	private readonly itemModel = new GtkListStore(['string', 'string', 'string', 'string', 'string', 'string']);
	private readonly sidepane = new GtkTreeView({ model: this.categoryModel, 'headers-visible': false, 'selection-mode': 'browse', visible: true });
	private view?: GtkTreeView | GtkIconView;
	private readonly buttonLaunch = new GtkButton({ sensitive: false, visible: true });
	private readonly buttonPreferences = new GtkButton({ visible: true });
	private readonly launchImage = new GtkImage({ 'icon-name': 'system-run-symbolic', 'pixel-size': 16, visible: true });
	private readonly preferencesImage = new GtkImage({ 'icon-name': 'preferences-system-symbolic', 'pixel-size': 16, visible: true });
	private state?: State;
	private settings: Preferences = { ...defaults };
	private expanded?: boolean;
	private sync = false;
	private menu?: GtkMenu;
	private preferences?: AppfinderPreferencesView;
	private confirmation?: GtkDialog;
	private icons = new Map<string, string>();
	private rowIters = new Map<string, TreeIter>();
	private categoryIters = new Map<string, TreeIter>();
	private completionText = '';
	private renderedRows = '';
	private renderedCategories = '';
	private focusNext = false;
	private dead = false;

	constructor(private readonly context: ViewContext) {
		this.window.addCssClass('xfce4-appfinder');
		this.window.element.style.width = '100%';
		this.window.element.style.height = '100%';
		this.vbox.element.style.padding = '6px';
		this.vbox.element.style.height = '100%';
		this.vbox.element.style.boxSizing = 'border-box';
		this.window.add(this.vbox);
		const header = box('horizontal', 6);
		this.vbox.packStart(header);
		this.image.addCssClass('application-icon');
		this.image.setSizeRequest(48, 48);
		header.packStart(this.image, false, false);
		header.packStart(this.entry, true, true);
		this.entry.setIconFromIconName('secondary', 'go-down-symbolic');
		this.entry.setIconTooltipText('secondary', 'Toggle view mode');
		this.entry.connect('icon-release', (_, position) => {
			if (position === 'secondary') this.toggleView();
		});
		this.entry.connect('changed', () => {
			if (this.sync) return;
			this.completionText = this.entry.getText();
			this.entry.setIconFromIconName('primary', '');
			this.entry.setIconTooltipText('primary', '');
			this.context.send('search', { text: this.entry.getText() });
		});
		this.entry.connect('activate', () => this.entryActivate());
		this.entry.connect('key-press-event', (_, event: KeyboardEvent) => this.entryKeyPressEvent(event));
		this.completion.setModel(this.completionModel);
		this.entry.setCompletion(this.completion);

		this.vbox.packStart(this.pane, true, true);
		this.pane.pack1(this.categoryScroll);
		this.sidepane.appendColumn(new GtkTreeViewColumn({ textColumn: 1, iconColumn: 2, expand: true }));
		this.sidepane.setRowSeparatorFunc((model, iter) => model.get(iter, 0) === '');
		this.categoryScroll.add(this.sidepane);
		this.sidepane.connect('selection-changed', () => {
			if (this.sync) return;
			const path = this.sidepane.getSelectedPaths()[0];
			const iter = path && this.categoryModel.getIter(path);
			if (iter) this.context.send('category', { id: this.categoryModel.get<string>(iter, 0) });
		});
		this.sidepane.connect('key-press-event', (_, event: KeyboardEvent) => {
			if (event.key === 'ArrowRight') { this.view?.grabFocus(); return true; }
			return false;
		});
		this.pane.pack2(this.viewScroll);
		this.createItemView(false);
		this.pane.connect('notify::position', () => {
			if (!this.sync) this.context.send('configure', { pane: this.pane.getProperty<number>('position') });
		});

		const footer = box('horizontal');
		this.vbox.packStart(footer);
		// GtkButton's image-spacing style property defaults to 2 (gtkbutton.c).
		const preferencesBox = box('horizontal', 2);
		preferencesBox.add(this.preferencesImage);
		preferencesBox.add(label('Preferences'));
		this.buttonPreferences.add(preferencesBox);
		footer.packStart(this.buttonPreferences, false, false);
		this.buttonPreferences.connect('clicked', () => this.context.send('preferences'));
		const launchBox = box('horizontal', 2);
		launchBox.add(this.launchImage);
		launchBox.add(label('Launch'));
		this.buttonLaunch.add(launchBox);
		footer.packEnd(this.buttonLaunch, false, false);
		this.buttonLaunch.connect('clicked', () => this.launchClicked());

		this.window.connect('key-press-event', (_, event: KeyboardEvent) => this.keyPressEvent(event));
		this.window.connect('delete-event', () => { this.close(); return true; });
		this.window.connect('closed', () => this.close());
		this.window.connect('focus-out-event', (_, event: FocusEvent) => {
			if (this.settings['/close-on-focus-lost'] && !this.preferences && !this.menu && !this.confirmation &&
				!this.window.element.contains(event.relatedTarget as Node | null)) this.close();
		});
		this.context.root.append(this.window.element);
	}

	private createItemView(iconView: boolean): void {
		this.view?.destroy();
		const view = iconView
			? new GtkIconView({ model: this.itemModel, 'pixbuf-column': 2, 'text-column': 1, 'selection-mode': 'single', 'row-spacing': 0, visible: true })
			: new GtkTreeView({ model: this.itemModel, 'headers-visible': false, 'selection-mode': 'single', visible: true });
		if (view instanceof GtkTreeView) {
			view.appendColumn(new GtkTreeViewColumn({ textColumn: 1, iconColumn: 2, markupColumn: 3, spacing: 2, expand: true }));
		}
		view.connect('selection-changed', () => {
			if (!this.sync) this.context.send('select', { id: this.selectedId() });
		});
		view.connect(view instanceof GtkTreeView ? 'row-activated' : 'item-activated', (_, path: TreePath) => {
			const iter = this.itemModel.getIter(path);
			if (iter) this.context.send('activate', { id: this.itemModel.get<string>(iter, 0) });
		});
		view.connect('key-press-event', (_, event: KeyboardEvent) => this.treeviewKeyPressEvent(event));
		view.connect('popup-menu', (_, event: MouseEvent) => this.popupMenu(event));
		view.connect('button-release-event', (_, event: PointerEvent) => {
			if (view instanceof GtkIconView && event.button === 0 && this.settings['/single-click-execute']) {
				// Selection in the current vgtk implementation occurs on click, not press.
				// Wait until the click selects the path, then emit the upstream activation.
				setTimeout(() => { if (!this.dead) this.launchClicked(); }, 0);
			}
		});
		this.viewScroll.add(view);
		this.view = view;
		this.setItemWidth();
	}

	private setItemWidth(): void {
		if (!(this.view instanceof GtkIconView)) return;
		const size = this.settings['/item-icon-size'];
		const widths = [60, 72, 80, 96, 96, 168, 160];
		const padding = [2, 2, 4, 4, 6, 6, 6];
		const beside = this.settings['/text-beside-icons'];
		this.view.setProperty('item-orientation', beside ? 'horizontal' : 'vertical');
		this.view.setProperty('item-padding', padding[size]);
		this.view.setProperty('item-width', widths[size] * (beside ? 2 : 1));
	}

	private selectedId(): string | undefined {
		const path = this.view?.getSelectedPaths()[0];
		const iter = path && this.itemModel.getIter(path);
		return iter ? this.itemModel.get<string>(iter, 0) : undefined;
	}

	private entryActivate(): void {
		if (this.expanded && !this.selectedId()) return;
		if (!this.expanded && !this.entry.getText()) return;
		this.launchClicked();
	}

	private launchClicked(): void {
		if (this.expanded) this.context.send('activate', { id: this.selectedId() });
		else if (this.entry.getText()) this.context.send('activate', { text: this.entry.getText() });
	}

	private toggleView(): void {
		this.context.send('set-expanded', { expanded: !this.expanded });
	}

	private keyPressEvent(event: KeyboardEvent): boolean {
		if (event.key === 'Escape') { this.close(); return true; }
		if (!event.ctrlKey) return false;
		switch (event.key.toLowerCase()) {
			case 'l':
				this.entry.grabFocus();
				this.entry.input.select();
				return true;
			case '1':
			case '2':
				this.setSetting('/icon-view', event.key === '1');
				return true;
			case '+':
			case '=':
			case '-':
			case '0': {
				const size = event.key === '0' ? 2 : this.settings['/item-icon-size'] + (event.key === '-' ? -1 : 1);
				this.setSetting('/item-icon-size', Math.max(0, Math.min(6, size)));
				return true;
			}
		}
		return false;
	}

	private entryKeyPressEvent(event: KeyboardEvent): boolean {
		const direction = navigationKey(event);
		if (!direction) return false;
		if (!this.expanded) {
			if (direction > 0) { this.toggleView(); return true; }
			return false;
		}
		if (direction < 0) { this.toggleView(); return true; }
		if (this.view instanceof GtkTreeView) this.moveSelection(1);
		this.view?.grabFocus();
		return true;
	}

	private treeviewKeyPressEvent(event: KeyboardEvent): boolean {
		if (event.key === 'ArrowLeft') {
			if (!this.settings['/hide-category-pane']) this.sidepane.grabFocus();
			return true;
		}
		const direction = navigationKey(event);
		if (direction !== 0) {
			if (direction < 0 && this.view?.getSelectedPaths()[0]?.[0] === 0) this.entry.grabFocus();
			else this.moveSelection(direction);
			return true;
		}
		if (event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
			this.entry.grabFocus();
			const input = this.entry.input;
			const start = input.selectionStart ?? input.value.length;
			const end = input.selectionEnd ?? start;
			input.setRangeText(event.key, start, end, 'end');
			this.entry.setText(input.value);
			return true;
		}
		return false;
	}

	private moveSelection(delta: number): void {
		const current = this.view?.getSelectedPaths()[0]?.[0] ?? -1;
		const next = Math.max(0, Math.min(this.itemModel.getRows().length - 1, current + delta));
		this.view?.selectPath([next]);
	}

	private setSetting(path: Preference, value: boolean | number | string): void {
		this.context.send('setting', { path, value });
	}

	private popupMenu(event: MouseEvent): boolean {
		const view = this.view;
		if (view instanceof GtkTreeView && event.clientX !== 0) {
			const rect = view.element.getBoundingClientRect();
			const path = view.getPathAtPos(event.clientX - rect.left, event.clientY - rect.top);
			if (path) view.selectPath(path);
		}
		const row = this.state?.rows.find(item => item.id === this.selectedId());
		if (!row?.desktop) return false;
		this.menu?.destroy();
		const menu = new GtkMenu();
		this.menu = menu;
		const add = (text: string, icon: string, callback?: () => void, sensitive = true) => {
			const item = new GtkImageMenuItem({ label: text, 'icon-name': icon, src: this.icons.get('chrome:' + icon), visible: true, sensitive });
			if (callback) item.connect('activate', callback);
			menu.append(item);
		};
		const separator = () => menu.append(new GtkSeparator({ orientation: 'horizontal', visible: true }));
		add(row.title, '', undefined, false);
		separator();
		for (const action of row.actions) add(action.name, '', () => this.context.send('activate', { id: row.id, action: action.id, keepOpen: true }));
		if (row.actions.length) separator();
		add(row.favorite ? 'Remove From Favorites' : 'Add to Favorites', row.favorite ? 'list-remove-symbolic' : 'bookmark-new-symbolic',
			() => this.context.send('favorite', { id: row.id }));
		separator();
		add('Launch', 'system-run-symbolic', () => this.context.send('activate', { id: row.id, keepOpen: true }));
		add('Edit', 'document-properties-symbolic', () => this.context.send('desktop-edit', { id: row.id }));
		add('Revert', 'document-revert-symbolic', () => this.confirmDesktop(row, 'revert'), row.canRevert);
		add('Hide', '', () => this.confirmDesktop(row, 'hide'), row.local);
		menu.connect('deactivate', () => {
			if (this.menu === menu) this.menu = undefined;
			queueMicrotask(() => menu.destroy());
		});
		if (event.clientX || event.clientY) menu.popupAtPointer(event);
		else if (view) menu.popupAtWidget(view);
		return true;
	}

	private confirmDesktop(row: Row, action: 'revert' | 'hide'): void {
		this.confirmation?.destroy();
		const dialog = new GtkDialog({ title: 'Application Finder', modal: true, visible: true });
		this.confirmation = dialog;
		const caption = action === 'revert'
			? 'This will permanently remove the custom desktop file from your home directory.'
			: 'To unhide the item you have to manually remove the desktop file from "' + this.state?.applicationsDirectory + '" or open the file in the same directory and remove the line "Hidden=true".';
		dialog.getContentArea().add(label('Are you sure you want to ' + action + ' "' + row.title + '"?'));
		dialog.getContentArea().add(label(caption));
		dialog.addButton('Cancel', -6);
		dialog.addButton(action === 'revert' ? 'Confirm' : 'Hide', -5);
		dialog.connect('response', (_, response) => {
			if (response === -5) this.context.send('desktop-' + action, { id: row.id, confirmed: true });
			this.confirmation = undefined;
			dialog.destroy();
			this.entry.grabFocus();
		});
		// Mount on the real desktop WM when the host is available.
		if (this.context.mountTransient) this.context.mountTransient(dialog);
		else this.context.root.append(dialog.element);
		dialog.present();
	}

	private applyState(state: State): void {
		this.sync = true;
		try {
			const previous = this.state;
			this.state = state;
			this.settings = state.settings;
			if (previous?.settings['/icon-view'] !== state.settings['/icon-view']) this.createItemView(state.settings['/icon-view']);
			this.setItemWidth();
			if (this.view instanceof GtkTreeView) {
				this.view.setProperty('activate-on-single-click', this.settings['/single-click-execute']);
				this.view.getColumns()[0]?.setProperty('iconSize', iconSizes[this.settings['/item-icon-size']]);
			}
			this.sidepane.getColumns()[0]?.setProperty('iconSize', iconSizes[this.settings['/category-icon-size']]);
			this.window.setProperty('decorated', !state.settings['/hide-window-decorations']);
			this.pane.setProperty('position', state.settings['/last/pane-position']);
			this.categoryScroll.setVisible(!state.settings['/hide-category-pane']);
			if (state.expanded !== this.expanded) {
				this.expanded = state.expanded;
				this.pane.setVisible(state.expanded);
				this.entry.setIconFromIconName('secondary', state.expanded ? 'go-up-symbolic' : 'go-down-symbolic');
				this.entry.setCompletion(state.expanded ? undefined : this.completion);
				this.completion.setProperty('popup-completion', !state.settings['/disable-completion']);
				this.entry.showCompletion([]);
				if (previous) this.window.resize(state.settings['/last/window-width'], state.expanded ? state.settings['/last/window-height'] : 80);
			}
			const categoryKey = JSON.stringify(state.categories);
			if (categoryKey !== this.renderedCategories) {
				this.renderedCategories = categoryKey;
				syncRows(this.categoryModel, this.categoryIters, state.categories.map(category => {
					const id = category?.id ?? '';
					return [id, category?.name ?? '', this.icons.get('category:' + id) ?? ''];
				}));
			}
			const categoryIter = this.categoryIters.get(state.category);
			if (categoryIter) this.sidepane.selectPath(this.categoryModel.getPath(categoryIter));
			const rowKey = JSON.stringify([state.settings['/item-icon-size'], state.rows]);
			if (rowKey !== this.renderedRows) {
				this.renderedRows = rowKey;
				syncRows(this.itemModel, this.rowIters, state.rows.map(row => [
					row.id, row.title, this.icons.get(row.id) ?? '',
					itemAbstract(row, this.settings['/item-icon-size']), row.tooltip ?? '', row.uri ?? '',
				]));
			}
			const selected = state.selected && this.rowIters.get(state.selected);
			if (selected) this.view?.selectPath(this.itemModel.getPath(selected));
			this.buttonLaunch.setSensitive(state.canLaunch);
			if (!state.expanded && state.text === this.entry.getText() && state.text === this.completionText) {
				this.completionModel.clear();
				for (const row of state.rows) this.completionModel.append([row.command]);
				this.completion.complete();
			}
			// appfinder-window.c constructs the first GtkImage from a physical
			// GdkPixbuf; update_image later installs a device-scaled surface.
			const size = state.imageSize ?? 32;
			const display = this.context.display;
			const scale = display?.monitors().find(monitor => monitor.id === display.activeMonitor())?.scale ?? 1;
			this.image.setFromIconName(state.imageIcon, previous ? size : size * scale);
			this.image.setFromFile(this.icons.get('image') ?? '');
			// main.c sets expanded mode before showing the toplevel.
			if (this.focusNext) {
				this.focusNext = false;
				this.window.show();
				this.entry.grabFocus();
			}
		} finally { this.sync = false; }
	}

	private applyIcons(batch: IconBatch): void {
		if (batch.generation !== this.state?.generation) return;
		for (const result of batch.results) {
			if (result.url) this.icons.set(result.id, result.url);
			else this.icons.delete(result.id);
			if (result.id === 'image') {
				// The resolved icon is the logical-size surface, not the initial pixbuf.
				this.image.setFromIconName(this.state.imageIcon, this.state.imageSize ?? 32);
				this.image.setFromFile(result.url ?? '');
			}
			else if (result.id.startsWith('category:')) {
				const iter = this.categoryIters.get(result.id.slice('category:'.length));
				if (iter) this.categoryModel.set(iter, 2, result.url ?? '');
			} else {
				const iter = this.rowIters.get(result.id);
				if (iter) this.itemModel.set(iter, 2, result.url ?? '');
			}
		}
		this.launchImage.setFromFile(this.icons.get('chrome:system-run-symbolic') ?? '');
		this.preferencesImage.setFromFile(this.icons.get('chrome:preferences-system-symbolic') ?? '');
		this.preferences?.updateIcons(this.icons);
	}

	receive(message: ProgramMessage): void {
		switch (message.type) {
			case 'open':
				this.sync = true;
				this.entry.setText('');
				this.sync = false;
				this.completionText = '';
				this.focusNext = true;
				break;
			case 'state': this.applyState(message.payload as unknown as State); break;
			case 'icons': this.applyIcons(message.payload as unknown as IconBatch); break;
			case 'present': this.entry.grabFocus(); break;
			case 'close': this.context.requestClose(); break;
			case 'preferences':
				if (!this.preferences) this.preferences = new AppfinderPreferencesView(this.context, () => {
					this.preferences = undefined;
					this.context.send('preferences-close');
					this.entry.grabFocus();
				});
				this.preferences.update(message.payload as unknown as PreferencesState);
				this.preferences.updateIcons(this.icons);
				break;
			case 'action-added': this.preferences?.selectAction((message.payload as { id: number }).id); break;
			case 'error':
				this.entry.setIconFromIconName('primary', 'dialog-error-symbolic');
				this.entry.setIconTooltipText('primary', String(message.payload));
				break;
		}
	}

	private close(): void {
		if (this.dead) return;
		this.context.requestClose();
	}

	dispose(): void {
		this.dead = true;
		this.preferences?.dispose();
		this.menu?.destroy();
		this.confirmation?.destroy();
		this.window.destroy();
		this.completion.dispose();
		this.completionModel.dispose();
		this.itemModel.dispose();
		this.categoryModel.dispose();
	}
}

function navigationKey(event: KeyboardEvent): number {
	if (event.key === 'ArrowDown' || (event.ctrlKey && event.key.toLowerCase() === 'n')) return 1;
	if (event.key === 'ArrowUp' || (event.ctrlKey && event.key.toLowerCase() === 'p')) return -1;
	return 0;
}
