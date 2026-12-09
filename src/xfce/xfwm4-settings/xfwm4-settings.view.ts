// xfwm4 4.20, settings-dialogs/xfwm4-settings.c and xfwm4-dialog.glade, 7cadce332.
// GPL-2.0-or-later. Shared vgtk owns rendering; the missing GTK/libxfce4ui
// widgets are explicit dependencies, not substituted HTML controls.
import { GtkAlignment, GtkBox, GtkButton, GtkComboBoxText, GtkDialog, GtkImage, GtkFontButton, GtkFontChooserDialog, GtkListStore,
	GtkScrolledWindow, GtkTreeView, GtkTreeViewColumn, acceleratorGetLabel, type TreeIter, type ViewContext } from '../../vgtk/index.ts';
import { DialogView, box, frame, label } from './dialog-view.ts';
import { XfwmSettings, doubleClickValues, titleAlignValues, sortChangedPosition, sortSequence,
	type ShortcutConflict, type SortOrder, type Theme, type ShortcutRow } from './xfwm4-settings.ts';
import { TitlebarLayout, dragIconName } from './titlebar-layout.ts';
import type { DialogContext } from './shortcut-dialog.ts';
import { XfceShortcutDialog } from '../libxfce4ui/xfce-shortcut-dialog.view.ts';
import { xfceShortcutConflictDialog, GTK_RESPONSE_ACCEPT, GTK_RESPONSE_REJECT } from '../libxfce4ui/xfce-shortcuts.ts';
import { xfceMessageDialogNew, runXfceMessageDialog } from '../libxfce4ui/xfce-dialogs.view.ts';
import { GTK_RESPONSE_OK, type XfceMessageDialogSpec } from '../libxfce4ui/xfce-dialogs.ts';
import type { FontFamily } from '../../vgtk/platform/choosers.ts';

// xfwm4-settings.c:62-65, the shortcuts list store columns.
const nameColumn = 0, featureColumn = 1, shortcutColumn = 2, labelColumn = 3;
// GTK_TREE_SORTABLE_UNSORTED_SORT_COLUMN_ID, the list store's initial state.
const unsorted = -2;
// Named icons the view cannot resolve itself: the worker looks them up and
// passes the URLs to setIcons. The button images come from xfwm4-dialog.glade
// image9 to image11 (GTK_ICON_SIZE_BUTTON); the drag icon is GTK's default.
export const xfwm4SettingsIcons: readonly {name: string; size: number}[] = [
	{name: 'document-edit-symbolic', size: 16},
	{name: 'edit-clear-symbolic', size: 16},
	{name: 'document-revert-symbolic', size: 16},
	{name: dragIconName, size: 32},
	// GTK_ICON_SIZE_DIALOG icons the capture and conflict dialogs show in the
	// view (xfce_shortcut_conflict_dialog): dialog-question and dialog-error.
	{name: 'dialog-question', size: 48},
	{name: 'dialog-error', size: 48},
];

export class XfwmSettingsView extends DialogView {
	private themes: Theme[] = [];
	private themesLoaded = false;
	private themeLoading = false;
	private readonly themeStore = new GtkListStore(['s']);
	private readonly themeTree = new GtkTreeView({model: this.themeStore, 'headers-visible': false});
	private readonly shortcutStore = new GtkListStore(['s', 's', 's', 's']);
	private readonly shortcutTree = new GtkTreeView({model: this.shortcutStore, 'selection-mode': 'multiple'});
	private readonly sortColumns: GtkTreeViewColumn[];
	private sortColumn = unsorted;
	private sortOrder: SortOrder = 'ascending';
	private readonly font: GtkFontButton;
	private readonly titlebar: TitlebarLayout;
	private readonly alignmentBox: GtkBox;
	private readonly layoutBox: GtkBox;
	private readonly buttonImages = new Map<string, GtkImage>();
	private iconUrls: Readonly<Record<string, string>> = {};
	private editing = false;
	private captureDialog?: XfceShortcutDialog;
	private validation?: {feature: string; shortcut: string; resolve: (conflict: ShortcutConflict | null) => void};

	// gtk_image_new_from_icon_name resolution for the vgtk images the capture
	// and conflict dialogs build; the worker looks the names up (setIcons).
	private readonly iconSource = (name: string, _size: number): string | undefined => this.iconUrls[name];

	constructor(context: ViewContext) {
		super(context);

		// Style tab
		const style = this.page('_Style', false);
		this.themeTree.appendColumn(new GtkTreeViewColumn({title: 'Theme', textColumn: 0, expand: true}));
		const themeScroll = new GtkScrolledWindow({
			'shadow-type': 'in',
			'width-request': 150,
			'height-request': 180,
			vexpand: true,
		});
		themeScroll.element.style.minWidth = '130px';
		themeScroll.element.style.minHeight = '160px';
		themeScroll.element.style.flex = '1 1 150px';
		themeScroll.element.style.boxSizing = 'border-box';
		themeScroll.element.style.border = '1px solid var(--vgtk-color-borders, #cfd6e6)';
		themeScroll.element.style.backgroundColor = 'var(--vgtk-color-theme_base_color, #ffffff)';
		themeScroll.add(this.themeTree);
		style.setProperty('spacing', 12);
		style.packStart(frame('The_me', themeScroll), false, true);
		const styleOptions = box(true, 18);
		styleOptions.element.style.minWidth = '0';
		const fontBox = box();
		const font = this.font = new GtkFontButton({hexpand: true});
		font.element.style.width = '100%';
		font.element.style.boxSizing = 'border-box';
		font.connect('choose-font', () => this.context.send('font-list'));
		font.connect('font-set', () => this.set('title_font', font.getFontName()));
		this.updateWith(values => font.setFontName(String(values.title_font)));
		fontBox.packStart(font, false, true);
		styleOptions.packStart(frame('Title fon_t', fontBox));
		const alignment = this.alignmentBox = box();
		const titlebar = this.titlebar = new TitlebarLayout(value => this.set('button_layout', value));
		// xfwm_settings_title_button_alignment_changed follows the combo row.
		this.choiceCombo(alignment, 'title_alignment', titleAlignValues, value => titlebar.setTitleAlignment(value));
		styleOptions.packStart(frame('Title _alignment', alignment));
		const layout = this.layoutBox = box();
		const layoutHint = label('Click and drag the buttons to change the layout');
		layoutHint.setProperty('wrap', true);
		layout.packStart(layoutHint);
		layout.packStart(titlebar);
		styleOptions.packStart(frame('Button layout', layout));
		style.packStart(styleOptions, true, true);
		titlebar.setTitleAlignment(undefined);
		// xfwm_settings_theme_selection_changed runs on every selection
		// change, including the one that empties the selection.
		this.themeTree.connect('selection-changed', () => {
			if (this.themeLoading) return;
			const selected = this.themeTree.getSelectedPaths()[0];
			const theme = selected && this.themes[selected[0]];
			if (theme) this.set('theme', theme.name);
			else this.themeSensitivity(false, false);
		});
		// /general/button_layout is read once (xfwm4-settings.c:479-482);
		// no property-changed handler follows it.
		let layoutRead = false;
		this.updateWith(values => {
			if (layoutRead) return;
			layoutRead = true;
			titlebar.applyProperty(String(values.button_layout));
		});

		// Keyboard tab
		const keyboard = this.page('_Keyboard');
		keyboard.packStart(label('Define shortcuts to perform _window manager actions:'));
		const actionColumn = new GtkTreeViewColumn({title: 'Action', textColumn: nameColumn, sortable: true, sortColumnId: nameColumn, expand: true});
		const labelTreeColumn = new GtkTreeViewColumn({title: 'Shortcut', textColumn: labelColumn, sortable: true, sortColumnId: labelColumn});
		this.sortColumns = [actionColumn, labelTreeColumn];
		for (const column of this.sortColumns) {
			column.connect('clicked', () => this.columnSort(column.getProperty<number>('sortColumnId')));
			this.shortcutTree.appendColumn(column);
		}
		const shortcuts = new GtkScrolledWindow({'shadow-type': 'in', vexpand: true, 'height-request': 160});
		shortcuts.element.style.minHeight = '150px';
		shortcuts.element.style.minWidth = '0';
		shortcuts.element.style.boxSizing = 'border-box';
		shortcuts.element.style.border = '1px solid var(--vgtk-color-borders, #cfd6e6)';
		shortcuts.element.style.backgroundColor = 'var(--vgtk-color-theme_base_color, #ffffff)';
		shortcuts.add(this.shortcutTree);
		const list = box(true, 6);
		list.packStart(shortcuts, true, true);
		keyboard.packStart(list, true, true);
		// xfwm4-dialog.glade alignment15: yalign 0, xscale 0 around hbox5.
		const actionsAlignment = new GtkAlignment({yalign: 0, xscale: 0, visible: true});
		const actions = box(false);
		Object.assign(actions.element.style, {flexWrap: 'wrap', rowGap: '6px'});
		const edit = new GtkButton({label: '_Edit', 'use-underline': true, image: this.buttonImage('document-edit-symbolic')});
		const clear = new GtkButton({label: '_Clear', 'use-underline': true, image: this.buttonImage('edit-clear-symbolic')});
		const reset = new GtkButton({label: '_Reset to Defaults', 'use-underline': true, image: this.buttonImage('document-revert-symbolic')});
		actions.packStart(edit, false, false);
		actions.packStart(clear, false, false);
		actions.packEnd(reset, false, false, 15);
		actionsAlignment.add(actions);
		keyboard.packStart(actionsAlignment);
		// Edit and Clear stay sensitive; with no selection they do nothing.
		this.shortcutTree.connect('row-activated', (_widget, path) => { void this.editShortcut(path as number[]); });
		edit.connect('clicked', () => { void this.editSelectedShortcuts(); });
		clear.connect('clicked', () => {
			const features = this.selectedRows().map(iter => this.shortcutStore.get<string>(iter, featureColumn));
			this.context.send('shortcut-clear', features);
		});
		reset.connect('clicked', () => this.context.send('shortcut-reset'));

		// Focus tab
		const focus = this.page('_Focus');
		focus.setProperty('spacing', 18);
		const focusModel = box();
		const focusRadios = box(false, 12);
		focusRadios.setProperty('homogeneous',true);
		const click = this.radio(focusRadios, 'click_to_focus', 'Click to foc_us', true);
		this.radio(focusRadios, 'click_to_focus', 'Focus follows _mouse', false, click);
		focusModel.packStart(focusRadios);
		// Only focus_delay_hbox follows the focus model; its label stays sensitive.
		const delayRow = this.scale(focusModel, 'focus_delay', '_Delay before window receives focus:', 5, 2000, 'Short', 'Long').parent!;
		this.updateWith(values => delayRow.setSensitive(!XfwmSettings.clickToFocusPropertyChanged(values.click_to_focus)));
		focus.packStart(frame('Focus model', focusModel));
		const newFocus = box();
		this.check(newFocus, 'focus_new', 'Automatically give focus to _newly created windows');
		focus.packStart(frame('New window focus', newFocus));
		const raise = box();
		this.check(raise, 'raise_on_focus', 'Automatically _raise windows when they receive focus');
		this.scale(raise, 'raise_delay', 'Delay _before raising focused window:', 5, 2000, 'Short', 'Long');
		focus.packStart(frame('Raise on focus', raise));
		const raiseClick = box();
		this.check(raiseClick, 'raise_on_click', 'Raise window when clicking _inside application window');
		focus.packStart(frame('Raise on click', raiseClick));

		// Advanced tab
		const advanced = this.page('Ad_vanced');
		advanced.setProperty('spacing', 18);
		const snap = box();
		const snapChecks = box(false, 12);
		this.check(snapChecks, 'snap_to_border', 'To screen _borders', false, true);
		this.check(snapChecks, 'snap_to_windows', 'To other _windows', false, true);
		snap.packStart(snapChecks);
		this.scale(snap, 'snap_width', 'Dis_tance:', 5, 100, 'Small', 'Wide');
		advanced.packStart(frame('Windows snapping', snap));
		const wrap = box();
		const wrapChecks = box(false, 12);
		this.check(wrapChecks, 'wrap_workspaces', 'With the mouse _pointer', false, true);
		this.check(wrapChecks, 'wrap_windows', 'With a _dragged window', false, true);
		wrap.packStart(wrapChecks);
		this.scale(wrap, 'wrap_resistance', '_Edge resistance:', 5, 100, 'Small', 'Wide');
		// xfwm4-dialog.glade:1350, the label packed just before the scale row.
		const wrapChildren = wrap.getChildren();
		wrapChildren[wrapChildren.length - 2]?.setProperty('selectable', true);
		advanced.packStart(frame('Wrap workspaces when reaching the screen edge', wrap));
		const hide = box(false, 12);
		this.check(hide, 'box_move', 'When _moving', false, true);
		this.check(hide, 'box_resize', 'When _resizing', false, true);
		advanced.packStart(frame('Hide content of windows', hide));
		const doubleClick = box();
		this.choiceCombo(doubleClick, 'double_click_action', doubleClickValues).setProperty('tooltip-text',
			'The action to perform when the title-bar is double-clicked');
		advanced.packStart(frame('Double click _action', doubleClick));
		this.mount();
	}

	// xfwm_settings_title_alignment_property_changed and
	// xfwm_settings_double_click_action_property_changed: a known value
	// selects its row, an unknown string keeps the previous one, and the
	// bindings deliver "center" or "maximize" for an unset value.
	private choiceCombo(parent: GtkBox, key: string, choices: readonly (readonly [string, string])[],
		changed?: (value: string | undefined) => void): GtkComboBoxText {
		const widget = new GtkComboBoxText({name: key});
		for (const [text, value] of choices) widget.append(value, text);
		widget.connect('changed', () => {
			const value = widget.getProperty<string | undefined>('active-id');
			changed?.(value);
			if (value !== undefined) this.set(key, value);
		});
		let launched = false;
		this.updateWith(values => {
			const value = values[key];
			if (choices.some(choice => choice[1] === value) && widget.getProperty('active-id') !== value) {
				widget.setProperty('active-id', value);
				// The combo "changed" handler is connected after the initial
				// read, so a later property change writes the row back.
				if (launched) this.context.send('set', {key, value});
			}
			launched = true;
		});
		parent.packStart(widget);
		return widget;
	}

	private buttonImage(name: string): GtkImage {
		const image = new GtkImage({'icon-name': name, 'pixel-size': 16, visible: true});
		this.buttonImages.set(name, image);
		return image;
	}
	setIcons(urls: Readonly<Record<string, string>>): void {
		this.iconUrls = urls;
		for (const [name, image] of this.buttonImages) if (urls[name]) image.setFromFile(urls[name]);
		if (urls[dragIconName]) this.titlebar.setDragIcon(urls[dragIconName]);
	}

	private themeSensitivity(buttonLayout: boolean, titleAlignment: boolean): void {
		this.layoutBox.setSensitive(buttonLayout);
		this.alignmentBox.setSensitive(titleAlignment);
	}
	// xfwm_settings_load_themes fills the list once; later messages carry the
	// sensitivities of xfwm_settings_theme_selection_changed. /general/theme
	// changes made elsewhere do not move the selection.
	setThemes(themes: Theme[]): void {
		const selected = themes.findIndex(theme => theme.selected);
		const first = !this.themesLoaded || themes.length !== this.themes.length ||
			themes.some((theme, i) => theme.name !== this.themes[i].name);
		this.themes = themes;
		if (first) {
			this.themesLoaded = true;
			this.themeLoading = true;
			try {
				this.themeStore.clear();
				for (const theme of themes) this.themeStore.append([theme.name]);
				if (selected >= 0) {
					this.themeTree.selectPath([selected]);
					this.themeTree.scrollToCell([selected], undefined, true, 0.5, 0.5);
				}
			} finally { this.themeLoading = false; }
			// Without an active row the handler never ran: both stay sensitive.
			if (selected < 0) { this.themeSensitivity(true, true); return; }
		}
		const theme = themes[selected];
		this.themeSensitivity(theme?.buttonLayout ?? false, theme?.titleAlignment ?? false);
	}

	// gtk_tree_view_column_set_sort_column_id: a click sorts ascending, a
	// click on the sorted column toggles the order (no default sort func).
	private columnSort(id: number): void {
		if (this.sortColumn === id) this.sortOrder = this.sortOrder === 'ascending' ? 'descending' : 'ascending';
		else { this.sortColumn = id; this.sortOrder = 'ascending'; }
		for (const column of this.sortColumns) {
			column.setProperty('sortOrder', column.getProperty<number>('sortColumnId') === this.sortColumn ? this.sortOrder : undefined);
		}
		const rows = this.shortcutStore.getRows();
		const sorted = sortSequence(rows, iter => this.shortcutStore.get<string>(iter, this.sortColumn), this.sortOrder);
		const order = sorted.map(iter => rows.indexOf(iter));
		if (order.some((old, i) => old !== i)) this.shortcutStore.reorder(order);
	}
	// gtk_list_store_set on the sort column runs gtk_list_store_sort_iter_changed.
	private sortIterChanged(iter: TreeIter, column: number): void {
		if (column !== this.sortColumn) return;
		const rows = this.shortcutStore.getRows();
		const index = rows.indexOf(iter);
		const position = sortChangedPosition(rows, index, row => this.shortcutStore.get<string>(row, this.sortColumn), this.sortOrder);
		if (position === index) return;
		const rest = rows.filter(row => row !== iter);
		rest.splice(position, 0, iter);
		this.shortcutStore.reorder(rest.map(row => rows.indexOf(row)));
	}
	setShortcuts(rows: ShortcutRow[]): void {
		const existing = new Map(this.shortcutStore.getRows().map(iter => [this.shortcutStore.get<string>(iter, featureColumn), iter]));
		for (const row of rows) {
			const text = acceleratorGetLabel(row.label);
			const iter = existing.get(row.feature);
			if (!iter) { this.shortcutStore.append([row.name, row.feature, row.shortcut, text]); continue; }
			if (this.shortcutStore.get<string>(iter, shortcutColumn) !== row.shortcut) this.shortcutStore.set(iter, shortcutColumn, row.shortcut);
			if (this.shortcutStore.get<string>(iter, labelColumn) !== text) {
				this.shortcutStore.set(iter, labelColumn, text);
				this.sortIterChanged(iter, labelColumn);
			}
		}
	}
	// gtk_tree_selection_get_selected_rows returns rows in tree order.
	private selectedRows(): TreeIter[] {
		return this.shortcutTree.getSelectedPaths().sort((a, b) => a[0] - b[0]).flatMap(path => {
			const iter = this.shortcutStore.getIter(path);
			return iter ? [iter] : [];
		});
	}
	private rowAction(iter: TreeIter): {feature: string; name: string} {
		return {feature: this.shortcutStore.get<string>(iter, featureColumn), name: this.shortcutStore.get<string>(iter, nameColumn)};
	}
	// xfwm4-settings.c xfwm_settings_shortcut_row_activated
	private async editShortcut(path: number[] | undefined): Promise<void> {
		const iter = path && this.shortcutStore.getIter(path);
		if (!iter) return;
		await this.editFeatures([this.rowAction(iter)]);
	}
	// xfwm4-settings.c xfwm_settings_shortcut_edit_clicked
	private async editSelectedShortcuts(): Promise<void> {
		await this.editFeatures(this.selectedRows().map(iter => this.rowAction(iter)));
	}
	private async editFeatures(rows: {feature: string; name: string}[]): Promise<void> {
		if (this.editing) return;
		this.editing = true;
		const grab = (this.context as DialogContext).keyboardGrab;
		try {
			for (const {feature, name} of rows) {
				if (!this.editing) break;
				let replace = false;
				// XfceShortcutDialog with the port's validate-shortcut handler: a
				// conflict runs xfce_shortcut_conflict_dialog transient to the
				// capture dialog; GTK_RESPONSE_ACCEPT replaces the other binding.
				const dialog = new XfceShortcutDialog('xfwm4', name, feature, {
					label: acceleratorGetLabel,
					iconSource: this.iconSource,
					warning: (domain, message) => this.context.send('warn', {domain, message}),
					validate: async candidate => {
						replace = false;
						const conflict = await this.validate(feature, candidate);
						if (!conflict) return true;
						if (conflict.refused) return false;
						const response = await xfceShortcutConflictDialog(spec => this.runConflictDialog(spec, dialog.dialog),
							{owner: 'xfwm4', other: conflict.provider, shortcut: candidate, ownerAction: feature,
								otherAction: conflict.command, ignoreSameProvider: true, label: acceleratorGetLabel});
						replace = response === GTK_RESPONSE_ACCEPT;
						return replace;
					},
				});
				this.captureDialog = dialog;
				const response = await dialog.run(grab, widget => this.mountDialog(widget));
				this.captureDialog = undefined;
				if (!this.editing) break;
				// GTK_RESPONSE_REJECT is the Clear button; GTK_RESPONSE_OK an
				// accepted shortcut (xfwm_settings_shortcut_row_activated).
				if (response === GTK_RESPONSE_REJECT) this.context.send('shortcut-clear', [feature]);
				else if (response === GTK_RESPONSE_OK) {
					const shortcut = dialog.getShortcut();
					if (shortcut) this.context.send('shortcut-edit', {feature, shortcut, replace});
				}
			}
		} finally { this.editing = false; this.captureDialog = undefined; }
	}
	// xfce_message_dialog run transient to the capture dialog; it destroys the
	// dialog itself, so the mount is released on destroy.
	private runConflictDialog(spec: XfceMessageDialogSpec, parent: GtkDialog): Promise<number> {
		const {dialog} = xfceMessageDialogNew(spec, {parent, iconSource: this.iconSource});
		return runXfceMessageDialog(dialog, widget => {
			const release = this.mountDialog(widget);
			widget.connect('destroy', () => release());
		});
	}
	// xfwm_settings_validate_shortcut runs in the worker; it answers with
	// shortcut-validation.
	private validate(feature: string, shortcut: string): Promise<ShortcutConflict | null> {
		this.validation?.resolve({provider: '', command: '', refused: true});
		return new Promise(resolve => {
			this.validation = {feature, shortcut, resolve};
			this.context.send('shortcut-validate', {feature, shortcut});
		});
	}
	shortcutValidated(feature: string, shortcut: string, conflict: Partial<ShortcutConflict> & {command: string} | null): void {
		const pending = this.validation;
		if (!pending || pending.feature !== feature || pending.shortcut !== shortcut) return;
		this.validation = undefined;
		pending.resolve(conflict && {provider: conflict.provider ?? '', command: conflict.command, refused: conflict.refused});
	}

	setFonts(families: FontFamily[]): void {
		const chooser = new GtkFontChooserDialog({title: 'Pick a Font'});
		chooser.setFonts(families);
		const release = this.mountDialog(chooser);
		chooser.connect('response', (_sender, response) => {
			const name = Number(response) === -3 ? chooser.getFont() : undefined;
			release();
			chooser.destroy();
			if (name) this.font.chooseFont(name);
		});
		chooser.present();
	}
	override dispose(): void {
		this.editing = false;
		this.validation?.resolve({provider: '', command: '', refused: true});
		this.validation = undefined;
		// gtk_dialog_response (CANCEL) ends an open capture (xfce_shortcut_dialog_run).
		this.captureDialog?.dialog.response(-6);
		this.captureDialog = undefined;
		super.dispose();
	}
}
