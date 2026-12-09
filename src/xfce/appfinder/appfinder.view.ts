// xfce4-appfinder src/appfinder-window.c, 1ce6be94d8bc0abdd8fd565a55133a1be90496b8.
// View-side widget construction, keyboard input, completion and menus. Model,
// launching and persistence live in appfinder.worker.ts; DOM-free decisions in
// appfinder-window-ui.ts. GtkEntryCompletion (vgtk entryCompletion.ts) owns the
// completion timeout, inline prefix, popup keys and seat grab. GTK gaps
// (window state) are named in PORT_STATUS.md, not reimplemented.

import {
	GtkWindow, GtkBox, GtkEntry, GtkEntryCompletion, modifierMask, GtkImage, GtkPaned,
	GtkScrolledWindow, GtkTreeView, GtkTreeViewColumn, GtkIconView, GtkListStore,
	GtkButton, GtkLabel, GtkMenu, GtkMenuItem, GtkSeparatorMenuItem, GtkDialog,
	GdkCursor, gdkWindowSetCursor, dragSourceSet, dragSetIconSurface, dragSetIconName,
	type GdkDragContext, type GtkSelectionData, type ViewContext, type ViewProgram, type ProgramMessage, type TreePath, type TreeIter,
} from '../../vgtk';
import { defaults, iconSizes, type Preferences, type Preference } from './appfinder-preferences';
import { AppfinderPreferencesView, type PreferencesState } from './appfinder-preferences.view';
import { syncRows, itemAbstract } from './appfinder-row-model';
import {
	keyval, keys, windowKeyAction, entryKeyAction, treeviewKeyAction, popupMenuEntries, itemWidth,
	iconNames, collapsedHeight, revertConfirm, hideConfirm, type ConfirmDialog,
	iconCellAlignment, dragTargets, dragBeginIcon, dragUris,
} from './appfinder-window-ui';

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
interface DesktopConfirm { id: string; action: 'revert' | 'hide'; icon?: string; buttonIcon?: string }
interface DesktopError { primary: string; secondary: string; icon?: string; buttonIcon?: string }

const box = (orientation: 'horizontal' | 'vertical', spacing = 0) => new GtkBox({ orientation, spacing, visible: true });
const scroll = () => new GtkScrolledWindow({ 'hscrollbar-policy': 'never', 'vscrollbar-policy': 'automatic', 'shadow-type': 'etched-in', visible: true });
const label = (text: string) => new GtkLabel({ label: text, visible: true, xalign: 0 });
// gtk_label_new_with_mnemonic; gtk_button_new_with_mnemonic also makes the
// button the label's mnemonic widget.
const mnemonicLabel = (text: string, target?: GtkButton) => new GtkLabel({ label: text, 'use-underline': true, 'mnemonic-widget': target, visible: true, xalign: 0 });
const escapeMarkup = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
// gtktypes GtkResponseType
const response = { close: -7, yes: -8, no: -9 } as const;

export function createView(context: ViewContext): ViewProgram {
	return new AppfinderView(context);
}

// The preferences dialog's own toplevel view (port.ts openKeyedView).
export function createPreferencesView(context: ViewContext): ViewProgram {
	let preferences: AppfinderPreferencesView | undefined;
	let closed = false;
	return {
		receive(message) {
			if (closed || message.type !== 'preferences') return;
			preferences ??= new AppfinderPreferencesView(context, () => {
				closed = true;
				context.send('preferences-close');
			}, true);
			preferences.update(message.payload as unknown as PreferencesState);
		},
		dispose() {
			closed = true;
			preferences?.dispose();
		},
	};
}

class AppfinderView implements ViewProgram {
	private readonly window = new GtkWindow({ title: 'Application Finder', visible: false });
	private readonly vbox = box('vertical', 6);
	private readonly image = new GtkImage({ 'pixel-size': 32, visible: true });
	private readonly entry = new GtkEntry({ hexpand: true, valign: 'center', visible: true });
	private readonly completion = new GtkEntryCompletion();
	// The worker's get_visible_command rows for state.text: row id, command.
	private readonly completionModel = new GtkListStore(['string', 'string']);
	private readonly completionIters = new Map<string, TreeIter>();
	private readonly pane = new GtkPaned({ orientation: 'horizontal', position: 180, visible: true });
	private readonly categoryScroll = scroll();
	private readonly viewScroll = scroll();
	private readonly categoryModel = new GtkListStore(['string', 'string', 'string']);
	private readonly itemModel = new GtkListStore(['string', 'string', 'string', 'string', 'string', 'string']);
	private readonly sidepane = new GtkTreeView({ model: this.categoryModel, 'headers-visible': false, 'selection-mode': 'browse', visible: true });
	private view?: GtkTreeView | GtkIconView;
	private readonly buttonLaunch = new GtkButton({ sensitive: false, visible: true });
	private readonly buttonPreferences = new GtkButton({ visible: true });
	private readonly launchImage = new GtkImage({ 'icon-name': iconNames.execute, 'pixel-size': 16, visible: true });
	private readonly preferencesImage = new GtkImage({ 'icon-name': iconNames.preferences, 'pixel-size': 16, visible: true });
	private state?: State;
	private settings: Preferences = { ...defaults };
	private expanded?: boolean;
	private sync = false;
	private menu?: GtkMenu;
	private keepOpen = false;
	private confirmation?: GtkDialog;
	private icons = new Map<string, string>();
	private rowIters = new Map<string, TreeIter>();
	private categoryIters = new Map<string, TreeIter>();
	private renderedRows = '';
	private renderedCategories = '';
	private focusNext = false;
	private dead = false;
	// window->last_window_height, read from xfconf once per window
	private lastWindowHeight = defaults['/last/window-height'];
	private pointer?: { clientX: number; clientY: number };
	private hoverPath?: string;
	private pendingIconSize?: number;
	private themeStyle?: Element;
	private readonly scopedThemeChanged = () => {
		const next = this.findThemeStyle();
		if (!next || next === this.themeStyle) return;
		this.themeStyle = next;
		this.context.send('icon-theme-changed');
	};

	private findThemeStyle(): Element | undefined {
		const scope = this.context.themeScope;
		return Array.from(this.context.root.ownerDocument.querySelectorAll<HTMLElement>('style[data-vgtk-theme-scope]'))
			.find(style => style.dataset.vgtkThemeScope === scope);
	}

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
		Object.assign(this.entry.element.style, { minWidth: '0', maxWidth: '100%' });
		Object.assign(this.entry.input.style, { minWidth: '0', width: '100%' });
		header.packStart(this.entry, true, true);
		this.entry.setIconFromIconName('secondary', iconNames.goDown);
		this.entry.setIconTooltipText('secondary', 'Toggle view mode');
		// xfce_appfinder_window_entry_icon_released
		this.entry.connect('icon-release', (_, position) => {
			if (position === 'secondary') this.setExpanded(!this.expanded);
		});
		this.entry.connect('changed', () => {
			this.syncCompletionModel();
			if (!this.sync) this.entryChanged();
		});
		this.entry.connect('activate', () => this.entryActivate());
		this.entry.connect('key-press-event', (_, event: KeyboardEvent) => this.entryKeyPressEvent(event));
		this.completion.setModel(this.completionModel);
		this.completion.setMatchFunc(() => this.completionMatchFunc());
		this.completion.setTextColumn(1);
		this.completion.setPopupSingleMatch(true);
		this.completion.setInlineCompletion(true);
		this.completion.connect('match-selected', (_, model: GtkListStore, iter: TreeIter, state: number) => this.completionMatchSelected(model, iter, state));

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
		this.sidepane.connect('key-press-event', (_, event: KeyboardEvent) => this.sidepaneKeyPressEvent(event));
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
		preferencesBox.add(mnemonicLabel('_Preferences', this.buttonPreferences));
		this.buttonPreferences.add(preferencesBox);
		footer.packStart(this.buttonPreferences, false, false);
		this.buttonPreferences.connect('clicked', () => this.context.send('preferences'));
		const launchBox = box('horizontal', 2);
		launchBox.add(this.launchImage);
		launchBox.add(mnemonicLabel('La_unch', this.buttonLaunch));
		this.buttonLaunch.add(launchBox);
		footer.packEnd(this.buttonLaunch, false, false);
		this.buttonLaunch.connect('clicked', () => this.launchClicked());

		// GTK delivers a key event to the toplevel's key_press_event before
		// the focus widget, so the window handler listens in the capture phase.
		this.window.element.addEventListener('keydown', event => this.keyPressEvent(event), { capture: true });
		const track = (event: PointerEvent) => { this.pointer = { clientX: event.clientX, clientY: event.clientY }; };
		this.window.element.addEventListener('pointermove', track, { capture: true });
		this.window.element.addEventListener('pointerdown', track, { capture: true });
		this.window.connect('delete-event', () => { this.close(); return true; });
		this.window.connect('closed', () => this.close());
		// xfce_appfinder_window_focus_out; keep_open blocks it while preferences are shown
		this.window.connect('focus-out-event', (_, event: FocusEvent) => {
			if (this.settings['/close-on-focus-lost'] && !this.keepOpen && !this.menu && !this.confirmation &&
				!this.window.element.contains(event.relatedTarget as Node | null)) this.close();
		});
		this.context.root.append(this.window.element);
		this.themeStyle = this.findThemeStyle();
		this.context.root.ownerDocument.addEventListener('vgtk:theme-changed', this.scopedThemeChanged);
	}

	// xfce_appfinder_window_view
	private createItemView(iconView: boolean): void {
		this.view?.destroy();
		const singleClick = this.settings['/single-click-execute'];
		const view = iconView
			? new GtkIconView({ model: this.itemModel, 'pixbuf-column': 2, 'text-column': 1, 'tooltip-column': 4, 'selection-mode': 'single', 'row-spacing': 0, 'single-click-activate': singleClick, visible: true })
			: new GtkTreeView({ model: this.itemModel, 'headers-visible': false, 'selection-mode': 'single', 'activate-on-single-click': singleClick, 'tooltip-column': 4, visible: true });
		if (view instanceof GtkTreeView) {
			view.appendColumn(new GtkTreeViewColumn({ textColumn: 1, iconColumn: 2, markupColumn: 3, spacing: 2, expand: true }));
			view.connect('key-press-event', (_, event: KeyboardEvent) => this.treeviewKeyPressEvent(event));
		}
		view.connect('selection-changed', () => {
			if (!this.sync) this.context.send('select', { id: this.selectedId() });
		});
		view.connect(view instanceof GtkTreeView ? 'row-activated' : 'item-activated', () => this.rowActivated());
		view.connect('popup-menu', (_, event: MouseEvent) => this.popupMenuSignal(event));
		view.connect('button-press-event', (_, event: PointerEvent) => this.viewButtonPressEvent(event));
		view.connect('motion-notify-event', (_, event: PointerEvent) => this.viewMotionNotifyEvent(event));
		// gtk_drag_source_set (view, GDK_BUTTON1_MASK, target_list, GDK_ACTION_COPY)
		dragSourceSet(view, dragTargets, ['copy']);
		view.connect('drag-begin', (_, context: GdkDragContext) => this.dragBegin(context));
		view.connect('drag-data-get', (_, _context: GdkDragContext, data: GtkSelectionData) => this.dragDataGet(data));
		this.viewScroll.add(view);
		this.view = view;
		this.setItemWidth();
	}

	// xfce_appfinder_window_set_padding, on the entry's realize: center the
	// entry against the 48 px icon from its allocated height. The toplevel
	// is allocated before its children realize, so the height is the real one.
	private padded = false;
	private setPadding(): void {
		if (this.padded) return;
		const height = this.entry.element.getBoundingClientRect().height;
		if (!height) return;
		this.padded = true;
		this.entry.setProperty('margin-top', Math.max(0, Math.trunc((48 - height) / 2)));
	}

	// xfce_appfinder_window_set_item_width
	private setItemWidth(): void {
		if (!(this.view instanceof GtkIconView)) return;
		const width = itemWidth(this.settings['/item-icon-size'], this.settings['/text-beside-icons']);
		this.view.setProperty('item-orientation', width.orientation);
		this.view.setProperty('item-padding', width.padding);
		this.view.setProperty('item-width', width.width);
		// vgtk's renderers keep their alignment across orientation changes,
		// so apply what update_pixbuf_cell and update_text_cell set, plus the
		// horizontal yalign 0.5 workaround.
		const align = iconCellAlignment(width.orientation);
		this.view.setProperty('pixbuf-xalign', align.pixbufXalign);
		this.view.setProperty('pixbuf-yalign', align.pixbufYalign);
		this.view.setProperty('text-xalign', align.textXalign);
		this.view.setProperty('text-yalign', align.textYalign);
		this.view.setProperty('text-alignment', align.textAlignment);
		this.view.setProperty('text-ellipsize', width.ellipsize);
	}

	// xfce_appfinder_window_view_get_selected
	private selectedId(): string | undefined {
		const path = this.view?.getSelectedPaths()[0];
		const iter = path && this.itemModel.getIter(path);
		return iter ? this.itemModel.get<string>(iter, 0) : undefined;
	}

	// xfce_appfinder_window_view_get_selected_path
	private selectedIndex(): number | undefined {
		return this.view?.getSelectedPaths()[0]?.[0];
	}

	// gtk_tree_view_set_cursor on a path past the last row changes nothing.
	private setViewCursor(row: number): void {
		if (!(this.view instanceof GtkTreeView) || row < 0 || row >= this.itemModel.getRows().length) return;
		this.view.setCursor([row]);
	}

	private pathAtEvent(event: MouseEvent): TreePath | undefined {
		const view = this.view;
		if (!view) return undefined;
		const rect = view.element.getBoundingClientRect();
		if (view instanceof GtkTreeView) return view.getPathAtPos(event.clientX - rect.left, event.clientY - rect.top);
		// the icon view event window is its bin_window, the element's padding box
		return view.getPathAtPos(event.clientX - rect.left - view.element.clientLeft, event.clientY - rect.top - view.element.clientTop);
	}

	// xfce_appfinder_window_entry_changed and the collapsed half of
	// entry_changed_idle; the worker owns the filter and image.
	private entryChanged(): void {
		const text = this.entry.getText();
		if (!this.expanded) {
			// entry_changed_idle runs in the GTK process before the next key
			// event, so Return right after typing finds La_unch sensitive. The
			// worker's state comes back later; waiting for it dropped a fast
			// Return (the Chromium 1x differential, 2026-11-30).
			this.buttonLaunch.setSensitive(text.length > 0);
			this.entry.setIconFromIconName('primary', '');
			this.entry.setIconTooltipText('primary', '');
		}
		this.context.send('search', { text });
	}

	// The worker answers each search after GTK's completion timeout and
	// inline completion idle would have read the model. They wait until the
	// rows are the get_visible_command results for the entry text.
	private syncCompletionModel(): void {
		const state = this.state;
		if (!state || state.expanded || state.text !== this.entry.getText()) {
			this.completion.holdModel();
			return;
		}
		syncRows(this.completionModel, this.completionIters, state.rows.map(row => [row.id, row.command]));
		this.completion.releaseModel();
	}

	// xfce_appfinder_window_completion_match_func: the model rows are
	// already the worker's get_visible_command results for state.text.
	private completionMatchFunc(): boolean {
		return this.state?.text === this.entry.getText();
	}

	// xfce_appfinder_window_pointer_is_grabbed
	private pointerIsGrabbed(): boolean {
		return this.completion.hasGrab();
	}

	// xfce_appfinder_window_completion_match_selected; state is
	// gtk_get_current_event_state.
	private completionMatchSelected(model: GtkListStore, iter: TreeIter, state: number): boolean {
		if (!(state & modifierMask.control)) return false;
		this.entry.setText(String(model.get(iter, 1) ?? ''));
		// xfce_appfinder_window_execute_with_delay (g_idle_add)
		setTimeout(() => { if (!this.dead) this.launchClicked(); }, 0);
		return true;
	}

	// xfce_appfinder_window_entry_activate
	private entryActivate(): void {
		if (this.expanded) {
			if (this.selectedId() !== undefined) this.launchClicked();
		} else if (this.buttonLaunch.getProperty<boolean>('sensitive')) this.launchClicked();
	}

	// xfce_appfinder_window_launch_clicked; execute runs in the worker.
	// Hide the window on the same tick when closing on launch so there is zero
	// perceived delay waiting for the worker spawn roundtrip.
	private launchClicked(): void {
		if (this.expanded) {
			const id = this.selectedId();
			if (id === undefined) return;
			this.context.send('activate', { id });
		} else if (this.entry.getText()) {
			this.context.send('activate', { text: this.entry.getText() });
		} else {
			return;
		}
		if (!this.keepOpen) {
			const hostWin = this.context.root.closest<HTMLElement>('.vo-window');
			if (hostWin) hostWin.classList.add('vo-window-closing');
		}
	}

	// xfce_appfinder_window_row_activated
	private rowActivated(): void {
		if (this.selectedId() !== undefined || this.buttonLaunch.getProperty<boolean>('sensitive')) this.launchClicked();
	}

	// The view half of xfce_appfinder_window_set_expanded: the collapse
	// height capture, the error icon and the inline completion selection.
	// Geometry and the completion swap follow in applyState.
	private setExpanded(expanded: boolean): void {
		let height: number | undefined;
		if (!expanded && this.window.getProperty<boolean>('visible')) {
			height = Math.round(this.window.element.getBoundingClientRect().height) || undefined;
			if (height !== undefined) this.lastWindowHeight = height;
		}
		// gtk_editable_delete_selection while the completion is attached
		if (this.entry.getCompletion()) this.entry.deleteSelection();
		this.entry.setIconFromIconName('primary', '');
		this.entry.setIconTooltipText('primary', '');
		this.context.send('set-expanded', height === undefined ? { expanded } : { expanded, height });
	}

	// xfce_appfinder_window_key_press_event. While the completion holds the
	// seat grab, vgtk hands keys to the entry before they reach the window.
	private keyPressEvent(event: KeyboardEvent): void {
		if (event.isComposing) return;
		const action = windowKeyAction(keyval(event), event.ctrlKey, this.pendingIconSize ?? this.settings['/item-icon-size']);
		if (!action) return;
		event.preventDefault();
		event.stopPropagation();
		switch (action.type) {
			case 'destroy':
				this.close();
				break;
			case 'focus-entry':
				this.entry.grabFocus();
				this.entry.input.select();
				break;
			case 'icon-view':
				this.setSetting('/icon-view', action.value);
				break;
			case 'icon-size':
				// the C writes the model property, bound to xfconf
				this.pendingIconSize = action.value;
				this.setSetting('/item-icon-size', action.value);
				break;
		}
	}

	// xfce_appfinder_window_entry_key_press_event
	private entryKeyPressEvent(event: KeyboardEvent): boolean {
		const value = keyval(event);
		const grabbed = this.pointerIsGrabbed();
		const action = entryKeyAction(value, event.ctrlKey, !!this.expanded, grabbed, this.view instanceof GtkTreeView, this.selectedIndex());
		switch (action.type) {
			case 'swallow': return true;
			case 'expand':
				this.setExpanded(true);
				return true;
			case 'collapse':
				this.setExpanded(false);
				return true;
			case 'focus-view':
				if (action.cursor !== undefined) this.setViewCursor(action.cursor);
				this.view?.grabFocus();
				return true;
		}
		return false;
	}

	// xfce_appfinder_window_treeview_key_press_event for window->view
	private treeviewKeyPressEvent(event: KeyboardEvent): boolean {
		const action = treeviewKeyAction('view', keyval(event), event.ctrlKey, this.selectedIndex());
		switch (action.type) {
			case 'pass': return false;
			case 'entry-pass':
				this.entry.grabFocus();
				return false;
			case 'sidepane':
				// gtk_widget_get_realized: the pane exists once it was shown
				if (this.categoryScroll.getProperty<boolean>('visible')) this.sidepane.grabFocus();
				event.stopImmediatePropagation();
				return true;
			case 'cursor':
				this.setViewCursor(action.row);
				event.stopImmediatePropagation();
				return true;
		}
		// grab the entry and gtk_propagate_event the key to it
		event.stopImmediatePropagation();
		this.entry.grabFocus();
		if (this.entryKeyPressEvent(event)) {
			event.preventDefault();
			return false;
		}
		if (keyval(event) === keys.Return) {
			event.preventDefault();
			this.entryActivate();
			return false;
		}
		if ([...event.key].length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
			event.preventDefault();
			const input = this.entry.input;
			const start = input.selectionStart ?? input.value.length;
			const end = input.selectionEnd ?? start;
			input.setRangeText(event.key, start, end, 'end');
			this.entry.setText(input.value);
		}
		// other keys keep their default action, which the browser applies to
		// the newly focused entry input
		return false;
	}

	// xfce_appfinder_window_treeview_key_press_event for the sidepane, and the
	// start-interactive-search binding (Ctrl+F) that grabs the entry.
	private sidepaneKeyPressEvent(event: KeyboardEvent): boolean {
		const value = keyval(event);
		if (treeviewKeyAction('sidepane', value, event.ctrlKey, undefined).type === 'view') {
			this.view?.grabFocus();
			event.stopImmediatePropagation();
			return true;
		}
		if (event.ctrlKey && (value === keys.f || value === keys.F)) {
			this.entry.grabFocus();
			return true;
		}
		return false;
	}

	private setSetting(path: Preference, value: boolean | number | string): void {
		this.context.send('setting', { path, value });
	}

	// xfce_appfinder_window_view_button_press_event: GDK button 3 is DOM button 2.
	private viewButtonPressEvent(event: PointerEvent): boolean {
		const view = this.view;
		if (!view) return false;
		// GtkTreeView selects the row on a primary press (its multipress
		// gesture), before any drag starts; vgtk's tree selects on click, so
		// a drag of an unselected row would carry the old selection.
		if (event.button === 0 && view instanceof GtkTreeView) {
			const path = this.pathAtEvent(event);
			if (path) view.setCursor(path);
			return false;
		}
		if (event.button !== 2) return false;
		const path = this.pathAtEvent(event);
		if (!path) return false;
		if (view instanceof GtkTreeView) view.setCursor(path);
		else {
			view.selectPath(path);
			view.setCursor(path);
		}
		return this.popupMenu();
	}

	// The DOM contextmenu event. A mouse button already went through
	// button_press_event; GTK emits popup-menu for the keyboard only.
	private popupMenuSignal(event: MouseEvent): boolean {
		if (event.button === 2) return true;
		this.popupMenu();
		return true;
	}

	// xfce_appfinder_window_view_motion_notify_event: GDK_HAND2 over rows in
	// single-click mode. hover_path survives a view rebuild, as in the C.
	private viewMotionNotifyEvent(event: PointerEvent): boolean {
		const view = this.view;
		if (!view) return false;
		const singleClick = view instanceof GtkTreeView ? view.getProperty<boolean>('activate-on-single-click') : view.getProperty<boolean>('single-click-activate');
		const path = singleClick ? this.pathAtEvent(event) : undefined;
		if (path) {
			const key = path.join(':');
			if (key !== this.hoverPath) {
				this.hoverPath = key;
				gdkWindowSetCursor(view, GdkCursor.newForDisplay('hand2'));
			}
		} else if (this.hoverPath !== undefined) {
			this.hoverPath = undefined;
			gdkWindowSetCursor(view, null);
		}
		return false;
	}

	private selectedRow(): Row | undefined {
		const id = this.selectedId();
		return id === undefined ? undefined : this.state?.rows.find(row => row.id === id);
	}

	// xfce_appfinder_window_drag_begin. ICON_LARGE is the 48 px icon of the
	// selected desktop row, which the worker already resolves as the header
	// image; the dialog-error icon is looked up at GTK_ICON_SIZE_DND.
	private dragBegin(context: GdkDragContext): void {
		const row = this.selectedRow();
		const icon = dragBeginIcon(row);
		if (icon.kind === 'name') dragSetIconName(context, icon.name, 0, 0, this.icons.get('dnd:' + icon.name));
		else if (icon.kind === 'surface' && row && this.state?.imageIcon === row.iconName && this.state.imageSize === 48) {
			const url = this.icons.get('image');
			if (url) dragSetIconSurface(context, { url, width: 48, height: 48 });
		}
	}

	// xfce_appfinder_window_drag_data_get
	private dragDataGet(data: GtkSelectionData): void {
		const uris = dragUris(this.selectedRow());
		if (uris) data.setUris(uris);
	}

	// xfce_appfinder_window_popup_menu
	private popupMenu(): boolean {
		const view = this.view;
		const row = this.state?.rows.find(item => item.id === this.selectedId());
		const entries = row && this.state ? popupMenuEntries(row, this.state.applicationsDirectory) : undefined;
		if (!row || !entries) return false;
		this.menu?.destroy();
		const menu = new GtkMenu({ 'reserve-toggle-size': false });
		this.menu = menu;
		for (const entry of entries) {
			if (entry.kind === 'separator') {
				menu.append(new GtkSeparatorMenuItem({ visible: true }));
				continue;
			}
			const item = new GtkMenuItem({ visible: true, sensitive: entry.sensitive });
			const content = box('horizontal', 6);
			content.add(new GtkImage({ 'icon-name': entry.icon, src: entry.icon ? this.icons.get('chrome:' + entry.icon) ?? '' : '', 'pixel-size': 16, visible: true }));
			content.add(entry.mnemonic ? mnemonicLabel(entry.label) : label(entry.label));
			item.add(content);
			item.connect('activate', () => {
				if (entry.action !== undefined) this.context.send('activate', { id: row.id, action: entry.action, keepOpen: true });
				else if (entry.command === 'favorite') this.context.send('favorite', { id: row.id });
				else if (entry.command === 'launch') this.context.send('activate', { id: row.id, keepOpen: true });
				else if (entry.command === 'edit') this.context.send('desktop-edit', { id: row.id });
				else if (entry.command === 'revert' || entry.command === 'hide') this.context.send('desktop-' + entry.command, { id: row.id });
			});
			menu.append(item);
		}
		// selection-done destroys the menu
		menu.connect('deactivate', () => {
			if (this.menu === menu) this.menu = undefined;
			queueMicrotask(() => menu.destroy());
		});
		// gtk_menu_popup_at_pointer, also for the keyboard popup-menu signal
		if (this.pointer) menu.popupAtPointer(this.pointer, view);
		else if (view) menu.popupAtWidget(view);
		return true;
	}

	// xfce_message_dialog as used by xfce_dialog_confirm and xfce_dialog_show_error
	private messageDialog(icon: string, iconUrl: string | undefined, primary: string, secondary: string,
		buttons: { label: string; response: number; icon?: string; iconUrl?: string }[], done: (response: number) => void): void {
		this.confirmation?.destroy();
		const dialog = new GtkDialog({ title: '', modal: true, 'default-width': 420, visible: true });
		Object.assign(dialog.getActionArea().element.style, { padding: '6px 10px 10px 10px', boxSizing: 'border-box' });
		this.confirmation = dialog;
		const row = box('horizontal', 12);
		row.setBorderWidth(12);
		row.packStart(new GtkImage({ 'icon-name': icon, src: iconUrl ?? '', 'pixel-size': 48, valign: 'start', visible: true }), false, false);
		const labels = box('vertical', 6);
		const primaryLabel = new GtkLabel({ visible: true, xalign: 0, wrap: true, 'max-width-chars': 50, vexpand: true, valign: 'end' });
		primaryLabel.setMarkup("<span weight='bold' size='large'>" + escapeMarkup(primary) + '</span>');
		labels.packStart(primaryLabel, true, true);
		labels.packStart(new GtkLabel({ label: secondary, visible: true, xalign: 0, wrap: true, 'max-width-chars': 70, vexpand: true, valign: 'start' }), true, true);
		row.packStart(labels, true, true);
		dialog.getContentArea().add(row);
		for (const button of buttons) {
			// xfce_gtk_button_new_mixed and gtk_dialog_add_button both use mnemonics.
			const widget = dialog.addButton(button.label, button.response);
			if (button.icon) {
				widget.setImage(new GtkImage({ 'icon-name': button.icon, src: button.iconUrl ?? '', 'pixel-size': 16, visible: true }));
				widget.setAlwaysShowImage(true);
			}
		}
		dialog.connect('response', (_, id: number) => {
			if (this.confirmation === dialog) this.confirmation = undefined;
			dialog.destroy();
			done(id);
		});
		if (this.context.mountTransient) this.context.mountTransient(dialog);
		else this.context.root.append(dialog.element);
		dialog.present();
	}

	// popup_menu_revert and popup_menu_hide: xfce_dialog_confirm
	private confirmDesktop(request: DesktopConfirm): void {
		const row = this.state?.rows.find(item => item.id === request.id);
		if (!row || !this.state) return;
		const text: ConfirmDialog = request.action === 'revert'
			? revertConfirm(row.title)
			: hideConfirm(row.title, this.state.applicationsDirectory);
		this.messageDialog(text.icon, request.icon, text.primary, text.secondary, [
			{ label: text.cancel, response: response.no },
			{ label: text.confirm, response: response.yes, icon: text.confirmIcon, iconUrl: request.buttonIcon },
		], id => {
			if (id === response.yes) this.context.send('desktop-' + request.action, { id: row.id, confirmed: true });
		});
	}

	private applyState(state: State): void {
		let insertPrefix = false;
		this.sync = true;
		try {
			const previous = this.state;
			this.state = state;
			this.settings = state.settings;
			this.pendingIconSize = undefined;
			if (!previous) {
				// xfce_appfinder_window_init reads these once per window
				this.lastWindowHeight = state.settings['/last/window-height'];
				if (state.settings['/disable-completion']) this.completion.setPopupCompletion(false);
				this.pane.setProperty('position', state.settings['/last/pane-position']);
			}
			// xfce_appfinder_window_property_changed
			if (state.settings['/icon-view'] !== this.view instanceof GtkIconView) {
				this.createItemView(state.settings['/icon-view']);
				// a new view starts without a selection
				if (previous) this.context.send('select', {});
			}
			this.setItemWidth();
			if (this.view instanceof GtkTreeView) {
				this.view.setProperty('activate-on-single-click', this.settings['/single-click-execute']);
				this.view.getColumns()[0]?.setProperty('iconSize', iconSizes[this.settings['/item-icon-size']]);
			} else this.view?.setProperty('single-click-activate', this.settings['/single-click-execute']);
			this.sidepane.getColumns()[0]?.setProperty('iconSize', iconSizes[this.settings['/category-icon-size']]);
			this.window.setProperty('decorated', !state.settings['/hide-window-decorations']);
			this.categoryScroll.setVisible(!state.settings['/hide-category-pane']);
			if (state.expanded !== this.expanded) {
				const initial = this.expanded === undefined;
				this.expanded = state.expanded;
				if (!initial) {
					const width = Math.round(this.window.element.getBoundingClientRect().width) || state.settings['/last/window-width'];
					this.window.resize(width, state.expanded ? this.lastWindowHeight : collapsedHeight);
				}
				this.pane.setVisible(state.expanded);
				this.entry.setIconFromIconName('secondary', state.expanded ? iconNames.goUp : iconNames.goDown);
				this.entry.setCompletion(state.expanded ? undefined : this.completion);
				insertPrefix = !state.expanded && this.entry.getText() !== '';
			}
			const categoryKey = JSON.stringify(state.categories);
			const categoriesChanged = categoryKey !== this.renderedCategories;
			if (categoriesChanged) {
				this.renderedCategories = categoryKey;
				syncRows(this.categoryModel, this.categoryIters, state.categories.map(category => {
					const id = category?.id ?? '';
					return [id, category?.name ?? '', this.icons.get('category:' + id) ?? ''];
				}));
			}
			const categoryIter = this.categoryIters.get(state.category);
			if (categoryIter && (categoriesChanged || previous?.category !== state.category)) this.sidepane.setCursor(this.categoryModel.getPath(categoryIter));
			const rowKey = JSON.stringify([state.settings['/item-icon-size'], state.rows]);
			if (rowKey !== this.renderedRows) {
				this.renderedRows = rowKey;
				syncRows(this.itemModel, this.rowIters, state.rows.map(row => [
					row.id, row.title, this.icons.get(row.id) ?? '',
					itemAbstract(row, this.settings['/item-icon-size']), row.tooltip ?? '', row.uri ?? '',
				]));
			}
			// entry_changed_idle: scroll to the top before moving the cursor
			if (state.expanded && previous && previous.text !== state.text && this.view instanceof GtkTreeView) this.viewScroll.getVadjustment().setValue(0);
			const selected = state.selected !== undefined ? this.rowIters.get(state.selected) : undefined;
			if (state.selected !== this.selectedId()) {
				if (!selected) this.view?.unselectAll();
				else if (this.view instanceof GtkTreeView) this.view.setCursor(this.itemModel.getPath(selected));
				else if (this.view) {
					this.view.selectPath(this.itemModel.getPath(selected));
					this.view.setCursor(this.itemModel.getPath(selected));
				}
			}
			// A collapsed state may answer an older entry text; the entry's
			// own text decides, as in entry_changed_idle.
			this.buttonLaunch.setSensitive(state.expanded ? state.canLaunch : this.entry.getText().length > 0);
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
				this.setPadding();
				this.entry.grabFocus();
			}
		} finally { this.sync = false; }
		this.syncCompletionModel();
		// set_expanded inserts the prefix right after gtk_entry_set_completion,
		// from the rows of this state when the entry text still matches them
		if (insertPrefix && this.completionMatchFunc()) this.completion.insertPrefix();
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
		this.launchImage.setFromFile(this.icons.get('chrome:' + iconNames.execute) ?? '');
		this.preferencesImage.setFromFile(this.icons.get('chrome:' + iconNames.preferences) ?? '');
	}

	receive(message: ProgramMessage): void {
		switch (message.type) {
			case 'open': {
				// main.c builds a new window, whose empty entry never ran the
				// completion's insert-text idle
				const completion = this.entry.getCompletion();
				this.entry.setCompletion(undefined);
				this.sync = true;
				this.entry.setText('');
				this.sync = false;
				this.entry.setCompletion(completion);
				this.focusNext = true;
				break;
			}
			case 'state': this.applyState(message.payload as unknown as State); break;
			case 'icons': this.applyIcons(message.payload as unknown as IconBatch); break;
			case 'present': this.entry.grabFocus(); break;
			case 'resize': {
				const size = message.payload as { width: number; height: number };
				this.window.resize(size.width, size.height);
				break;
			}
			case 'close': this.context.requestClose(); break;
			// xfce_appfinder_window_keep_open: set while this window is the
			// preferences dialog's attached appfinder.
			case 'keep-open': this.keepOpen = (message.payload as { value: boolean }).value; break;
			case 'desktop-confirm': this.confirmDesktop(message.payload as unknown as DesktopConfirm); break;
			case 'desktop-error': {
				// xfce_dialog_show_error
				const error = message.payload as unknown as DesktopError;
				this.messageDialog('dialog-error', error.icon, error.primary, error.secondary,
					[{ label: 'Close', response: response.close, icon: 'window-close-symbolic', iconUrl: error.buttonIcon }], () => {});
				break;
			}
			case 'error':
				this.entry.setIconFromIconName('primary', iconNames.dialogError);
				this.entry.setIconTooltipText('primary', String(message.payload));
				break;
			case 'entry-icon': {
				// xfce_appfinder_window_execute: error icon on failure, cleared on
				// success; the tooltip is the GError message or none.
				const icon = message.payload as { error: boolean; tooltip?: string };
				if (icon.error) {
					const hostWin = this.context.root.closest<HTMLElement>('.vo-window');
					if (hostWin) hostWin.classList.remove('vo-window-closing');
				}
				this.entry.setIconFromIconName('primary', icon.error ? iconNames.dialogError : '');
				this.entry.setIconTooltipText('primary', icon.tooltip ?? '');
				break;
			}
		}
	}

	private close(): void {
		if (this.dead) return;
		this.context.requestClose();
	}

	dispose(): void {
		this.dead = true;
		this.context.root.ownerDocument.removeEventListener('vgtk:theme-changed', this.scopedThemeChanged);
		this.menu?.destroy();
		this.confirmation?.destroy();
		this.window.destroy();
		this.completion.dispose();
		this.completionModel.dispose();
		this.itemModel.dispose();
		this.categoryModel.dispose();
	}
}
