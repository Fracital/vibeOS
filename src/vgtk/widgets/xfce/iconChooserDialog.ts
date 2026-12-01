// libxfce4ui 4.21 libxfce4ui/xfce-icon-chooser-dialog.c (LGPL-2.0-or-later).
// The XfceIconChooserModel rows and the icon URLs come from the worker
// (iconChooserModel.ts and the platform icons service); the image file
// chooser lists guest directories the worker supplies, never the browser's.
import { GtkDialog } from '../window';
import { GtkBox } from '../box';
import { GtkGrid } from '../grid';
import { GtkLabel } from '../label';
import { GtkButton } from '../button';
import { GtkEntry } from '../entry';
import { GtkComboBoxText } from '../misc';
import { GtkScrolledWindow } from '../scrolledWindow';
import { GtkIconView } from '../iconView';
import { GtkListStore, type TreeIter } from '../treeStore';
import type { WidgetProperties } from '../widget';
import { guestPath, type GuestFileEntry } from '../../platform/choosers';
import { XFCE_ICON_CHOOSER_CONTEXT_ALL, XFCE_ICON_CHOOSER_CONTEXT_FILE, type IconChooserItem } from './iconChooserModel';

const FILTER_ENTRY_DELAY = 300;
// CONTEXT_TITLES, "#" rows are separators
export const XFCE_ICON_CHOOSER_CONTEXT_TITLES = ['Action Icons', 'Animations', 'Application Icons', 'Menu Icons', 'Device Icons', 'Emblems', 'Emoticons',
	'File Type Icons', 'Location Icons', 'Status Icons', 'Stock Icons', 'Uncategorized Icons', '#', 'All Icons', '#', 'Image Files', '#', 'No Icon'];

// gtk_file_filter_add_pixbuf_formats: the MIME types and patterns of the
// gdk-pixbuf 2.42 loaders and the librsvg loader. gdk_pixbuf_get_file_info
// sniffs the file; the view has no I/O, so get_icon uses the same test.
const pixbufMimeTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/x-icon', 'image/vnd.microsoft.icon', 'application/x-navi-animation', 'image/bmp', 'image/x-bmp',
	'image/x-MS-bmp', 'image/tiff', 'image/x-xpixmap', 'image/x-xbitmap', 'image/x-tga', 'image/x-quicktime', 'image/qtif', 'image/x-portable-anymap', 'image/x-portable-bitmap',
	'image/x-portable-graymap', 'image/x-portable-pixmap', 'image/svg+xml', 'image/svg', 'image/svg-xml', 'image/vnd.adobe.svg+xml', 'text/xml-svg', 'image/svg+xml-compressed']);
const pixbufPatterns = /\.(png|jpe?g|jpe|gif|ico|cur|ani|bmp|tiff?|xpm|xbm|tga|targa|icb|vda|vst|tpic|qtif|qif|pnm|pbm|pgm|ppm|svgz?)$/i;
export function pixbufFormatMatches(entry: Pick<GuestFileEntry, 'name' | 'mimeType'>): boolean {
	return entry.mimeType ? pixbufMimeTypes.has(entry.mimeType) : pixbufPatterns.test(entry.name);
}

// The GtkFileChooserWidget (GTK_FILE_CHOOSER_ACTION_OPEN, local-only) part
// the dialog uses: current folder, the "Image Files" filter, set/get
// filename, selection-changed and file-activated.
export class XfceIconChooserFileView extends GtkBox {
	private readonly pathLabel: GtkLabel;
	private readonly listing: GtkBox;
	private folder = '/';
	private generation = 0;
	private selected?: GuestFileEntry;
	private pendingName?: string;
	private readonly rows = new Map<GtkButton, GuestFileEntry>();
	constructor(properties: WidgetProperties = {}) {
		super({ orientation: 'vertical', spacing: 6, ...properties });
		this.element.classList.add('g-filechooser');
		const toolbar = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true });
		const up = new GtkButton({ label: 'Up', visible: true });
		up.connect('clicked', () => this.requestFolder(guestPath(this.folder + '/..')));
		this.pathLabel = new GtkLabel({ label: '/', xalign: 0, visible: true });
		toolbar.packStart(up, false, false);
		toolbar.packStart(this.pathLabel, true, true);
		this.packStart(toolbar, false, true);
		const scrolled = new GtkScrolledWindow({ 'hscrollbar-policy': 'automatic', 'vscrollbar-policy': 'automatic', 'shadow-type': 'in', hexpand: true, vexpand: true, visible: true });
		this.listing = new GtkBox({ orientation: 'vertical', visible: true });
		scrolled.add(this.listing);
		this.packStart(scrolled, true, true);
		const filter = new GtkComboBoxText({ visible: true, sensitive: false, halign: 'end' });
		filter.appendText('Image Files');
		filter.setProperty('active', 0);
		this.packStart(filter, false, false);
	}
	// gtk_file_chooser_set_current_folder
	requestFolder(path: string): number {
		this.folder = guestPath(path);
		this.pathLabel.setText(this.folder);
		this.clearRows();
		const changed = this.selected !== undefined;
		this.selected = undefined;
		if (changed) this.emit('selection-changed');
		const generation = ++this.generation;
		this.emit('folder-requested', this.folder, generation);
		return generation;
	}
	private clearRows(): void {
		for (const row of this.rows.keys()) row.destroy();
		this.rows.clear();
	}
	// the folder listing, filtered by "Image Files" (folders always shown)
	setDirectory(path: string, entries: readonly GuestFileEntry[], generation = this.generation): void {
		if (guestPath(path) !== this.folder || generation !== this.generation) return;
		this.clearRows();
		for (const entry of entries) {
			if (entry.name.includes('/') || entry.name === '.' || entry.name === '..' || guestPath(entry.path) !== guestPath(this.folder + '/' + entry.name)) continue;
			if (!entry.directory && !pixbufFormatMatches(entry)) continue;
			const row = new GtkButton({ label: entry.name, relief: 'none', visible: true });
			row.connect('clicked', () => this.select(entry));
			row.element.addEventListener('dblclick', () => {
				if (entry.directory) this.requestFolder(entry.path);
				else { this.select(entry); this.emit('file-activated'); }
			});
			this.rows.set(row, entry);
			this.listing.packStart(row, false, true);
		}
		if (this.pendingName !== undefined) {
			const entry = entries.find(e => e.name === this.pendingName);
			this.pendingName = undefined;
			if (entry) this.select(entry);
		}
	}
	private select(entry: GuestFileEntry): void {
		this.selected = entry;
		for (const [row, value] of this.rows) row.element.classList.toggle('selected', value === entry);
		this.emit('selection-changed');
	}
	getCurrentFolder(): string { return this.folder; }
	// gtk_file_chooser_set_filename: show the parent folder, select the name
	setFilename(path: string): boolean {
		let file: string;
		try { file = guestPath(path); } catch { return false; }
		if (file === '/') return false;
		const slash = file.lastIndexOf('/');
		this.requestFolder(file.slice(0, slash) || '/');
		this.pendingName = file.slice(slash + 1);
		return true;
	}
	getFilename(): string | undefined { return this.selected && !this.selected.directory ? this.selected.path : undefined; }
	getSelectedEntry(): GuestFileEntry | undefined { return this.selected; }
}

// XfceIconChooserDialog. Signals for the owner: "model-requested" (once),
// "icons-requested"(names) for rows without a URL, and the file view's
// "folder-requested"(path, generation).
export class XfceIconChooserDialog extends GtkDialog {
	readonly combo: GtkComboBoxText;
	readonly filterEntry: GtkEntry;
	readonly iconChooser: GtkIconView;
	readonly fileChooser: XfceIconChooserFileView;
	private readonly scrolled: GtkScrolledWindow;
	private filterTimeout?: ReturnType<typeof setTimeout>;
	private casefoldedText?: string;
	private items: IconChooserItem[] = [];
	// the GtkTreeModelFilter over the model: name, URL, context, model row
	private readonly filter = new GtkListStore(['string', 'string', 'number', 'number']);
	private filterRows: { index: number; iter: TreeIter }[] = [];
	private readonly urls = new Map<string, string>();
	private readonly requested = new Set<string>();
	private requestFrame?: number;
	private readonly responseButtons = new Map<number, GtkButton[]>();
	private pendingIcon?: string;
	private presented = false;
	constructor(properties: WidgetProperties = {}) {
		super({ 'default-width': 780, 'default-height': 560, ...properties });
		this.element.classList.add('g-xfce-icon-chooser-dialog');
		// add the main box
		const vbox = new GtkBox({ orientation: 'vertical', spacing: 6, 'border-width': 6, visible: true });
		this.getContentArea().packStart(vbox, true, true);
		// add the header table
		const table = new GtkGrid({ 'row-spacing': 6, 'column-spacing': 12, visible: true });
		vbox.packStart(table, false, false);
		// setup the context combo box
		this.combo = new GtkComboBoxText({ hexpand: true, visible: true });
		for (const title of XFCE_ICON_CHOOSER_CONTEXT_TITLES) this.combo.appendText(title);
		this.combo.setRowSeparatorFunc((combo, index) => combo.getRowText(index) === '#');
		table.attach(new GtkLabel({ label: 'Select _icon from:', 'use-underline': true, 'mnemonic-widget': this.combo, xalign: 0, yalign: 0.5, visible: true }), 0, 0);
		table.attach(this.combo, 1, 0);
		// search filter; the label follows the entry's visibility
		this.filterEntry = new GtkEntry({ hexpand: true });
		const searchLabel = new GtkLabel({ label: '_Search icon:', 'use-underline': true, 'mnemonic-widget': this.filterEntry, xalign: 0, yalign: 0.5, visible: false });
		this.filterEntry.connect('notify::visible', () => searchLabel.setVisible(this.filterEntry.getProperty<boolean>('visible')));
		table.attach(searchLabel, 0, 1);
		table.attach(this.filterEntry, 1, 1);
		this.filterEntry.connect('changed', () => this.entryChangedDelay());
		this.filterEntry.setIconFromIconName('secondary', 'edit-clear');
		this.filterEntry.setIconTooltipText('secondary', 'Clear search field');
		this.filterEntry.setIconSensitive('secondary', false);
		this.filterEntry.connect('icon-release', (_sender, position: string) => { if (position === 'secondary') this.filterEntry.setText(''); });
		// setup the scrolled window for the icon chooser
		this.scrolled = new GtkScrolledWindow({ 'shadow-type': 'etched-in', 'hscrollbar-policy': 'automatic', 'vscrollbar-policy': 'automatic', visible: true });
		vbox.packStart(this.scrolled, true, true);
		// setup the icon chooser: XfceCellRendererIcon at 48 px, then the
		// text renderer (word-char wrap at 104, centered, yalign 0)
		this.iconChooser = new GtkIconView({ model: this.filter, 'pixbuf-column': 1, 'pixbuf-size': 48, 'text-column': 0, 'item-width': -1,
			'text-wrap-width': 104, 'text-wrap-mode': 'word-char', 'text-xalign': 0.5, 'text-alignment': 'center', 'text-yalign': 0, visible: true });
		this.iconChooser.connect('notify::visible', () => this.scrolled.setVisible(this.iconChooser.getProperty<boolean>('visible')));
		this.iconChooser.connect('item-activated', () => this.activateDefault());
		this.iconChooser.connect('selection-changed', () => this.selectionChanged());
		// XfceIconView binds Ctrl+F to "start-interactive-search"
		this.iconChooser.element.addEventListener('keydown', event => {
			if ((event.key === 'f' || event.key === 'F') && event.ctrlKey && !event.altKey && !event.metaKey) { event.preventDefault(); this.startInteractiveSearch(); }
		});
		this.scrolled.add(this.iconChooser);
		this.scrolled.element.addEventListener('scroll', () => this.queueIconRequest(), { capture: true });
		// setup the file chooser (hidden by default)
		this.fileChooser = new XfceIconChooserFileView({ visible: false, 'no-show-all': true });
		this.fileChooser.connect('file-activated', () => this.activateDefault());
		this.fileChooser.connect('selection-changed', () => this.selectionChanged());
		vbox.packStart(this.fileChooser, true, true);
		// default to "All Icons", as the user will be able to narrow the
		// search using the interactive search
		this.combo.connect('changed', () => this.comboChanged());
		this.combo.setProperty('active', XFCE_ICON_CHOOSER_CONTEXT_ALL);
		// close: a delete event, also on Ctrl+W
		this.element.addEventListener('keydown', event => {
			if (event.key === 'Escape' || (event.key === 'w' || event.key === 'W') && event.ctrlKey && !event.altKey) {
				event.preventDefault(); event.stopImmediatePropagation(); this.close();
			}
		}, { capture: true });
		// start with interactive search
		this.startInteractiveSearch();
	}
	// the first present asks for the model; the image file chooser starts
	// at DATADIR/pixmaps unless set_icon chose a file
	override present(): void {
		const first = !this.presented;
		this.presented = true;
		super.present();
		if (first) {
			this.emit('model-requested');
			if (this.fileChooser.getCurrentFolder() === '/' && this.pendingIcon === undefined) this.fileChooser.requestFolder('/usr/share/pixmaps');
		}
	}
	override addButton(label: string, responseId: number): GtkButton {
		const button = super.addButton(label, responseId);
		this.responseButtons.set(responseId, [...this.responseButtons.get(responseId) ?? [], button]);
		this.selectionChanged();
		return button;
	}
	// gtk_dialog_set_response_sensitive
	setResponseSensitive(responseId: number, sensitive: boolean): void {
		for (const button of this.responseButtons.get(responseId) ?? []) button.setSensitive(sensitive);
	}
	// gtk_window_activate_default
	private activateDefault(): void {
		const id = this.getProperty<number>('default-response');
		if (this.responseButtons.get(id)?.some(button => button.getProperty('sensitive'))) this.response(id);
	}
	// xfce_icon_chooser_dialog_set_model with the worker's items
	setModel(items: readonly IconChooserItem[]): void {
		this.items = items.map(item => ({ ...item, otherNames: item.otherNames ? [...item.otherNames] : undefined }));
		for (const { iter } of this.filterRows) this.filter.remove(iter);
		this.filterRows = [];
		this.refilter();
		if (this.pendingIcon !== undefined) { const icon = this.pendingIcon; this.pendingIcon = undefined; this.setIcon(icon); }
	}
	// xfce_icon_chooser_dialog_visible_func
	private visibleFunc(item: IconChooserItem): boolean {
		const context = this.combo.getProperty<number>('active');
		if (context >= 0 && context < XFCE_ICON_CHOOSER_CONTEXT_ALL && context !== item.context) return false;
		if (this.casefoldedText !== undefined) return casefold(item.iconName).includes(this.casefoldedText);
		return true;
	}
	// gtk_tree_model_filter_refilter: rows keep their iters (and selection)
	// while they stay visible
	private refilter(): void {
		const visible: number[] = [];
		this.items.forEach((item, index) => { if (this.visibleFunc(item)) visible.push(index); });
		const keep = new Set(visible), next: { index: number; iter: TreeIter }[] = [];
		for (const row of this.filterRows) if (!keep.has(row.index)) this.filter.remove(row.iter);
		const old = this.filterRows.filter(row => keep.has(row.index));
		let o = 0;
		for (const index of visible) {
			if (old[o]?.index === index) { next.push(old[o++]); continue; }
			const item = this.items[index];
			next.push({ index, iter: this.filter.insert(next.length, [item.iconName, this.urls.get(item.iconName) ?? '', item.context, index]) });
		}
		this.filterRows = next;
		this.requestIcons();
	}
	// the cell renderer looks each icon up as it draws: ask for the rows in
	// view (or the first rows before the first layout), again on scrolling
	private queueIconRequest(): void {
		if (this.requestFrame !== undefined) return;
		this.requestFrame = requestAnimationFrame(() => { this.requestFrame = undefined; this.requestIcons(); });
	}
	private requestIcons(): void {
		if (!this.iconChooser.getProperty('visible') || !this.filterRows.length) return;
		const range = this.iconChooser.getVisibleRange();
		const start = range ? range.start[0] : 0, end = range ? range.end[0] + 24 : 63;
		const names: string[] = [];
		for (const row of this.filterRows.slice(start, end + 1)) {
			const name = this.items[row.index].iconName;
			if (!this.requested.has(name)) { this.requested.add(name); names.push(name); }
		}
		if (names.length) this.emit('icons-requested', names);
	}
	// the answer to "icons-requested": name to browser URL
	setIconUrls(urls: Readonly<Record<string, string>>): void {
		for (const [name, url] of Object.entries(urls)) this.urls.set(name, url);
		for (const row of this.filterRows) {
			const url = urls[this.items[row.index].iconName];
			if (url !== undefined) this.filter.set(row.iter, 1, url);
		}
	}
	// xfce_icon_chooser_dialog_start_interactive_search
	private startInteractiveSearch(): boolean {
		this.filterEntry.grabFocus();
		return true;
	}
	// xfce_icon_chooser_dialog_combo_changed
	private comboChanged(): void {
		const context = this.combo.getProperty<number>('active');
		if (context <= XFCE_ICON_CHOOSER_CONTEXT_ALL) {
			this.fileChooser.hide();
			this.iconChooser.show();
			this.filterEntry.show();
			this.refilter();
			const selected = this.iconChooser.getSelectedPaths()[0];
			if (selected) this.iconChooser.scrollToPath(selected, false, 0, 0);
		} else if (context === XFCE_ICON_CHOOSER_CONTEXT_FILE) {
			this.fileChooser.show();
			this.iconChooser.hide();
			this.filterEntry.hide();
		} else {
			this.fileChooser.hide();
			this.iconChooser.hide();
			this.filterEntry.hide();
		}
		this.selectionChanged();
	}
	// xfce_icon_chooser_dialog_entry_changed_delay
	private entryChangedDelay(): void {
		if (this.filterTimeout !== undefined) clearTimeout(this.filterTimeout);
		this.filterTimeout = setTimeout(() => this.entryChanged(), FILTER_ENTRY_DELAY);
	}
	// xfce_icon_chooser_dialog_entry_changed
	entryChanged(): void {
		if (this.filterTimeout !== undefined) clearTimeout(this.filterTimeout);
		this.filterTimeout = undefined;
		const text = this.filterEntry.getText();
		this.casefoldedText = text ? casefold(text) : undefined;
		this.filterEntry.setIconSensitive('secondary', text !== '');
		this.refilter();
	}
	// xfce_icon_chooser_dialog_selection_changed
	private selectionChanged(): void {
		if (!this.responseButtons) return;
		const icon = this.getIcon() !== undefined;
		for (const id of [-3, -10, -5, -8]) this.setResponseSensitive(id, icon);
	}
	// xfce_icon_chooser_dialog_get_icon: a theme icon name, an image file
	// path, "" for "No Icon", or undefined
	getIcon(): string | undefined {
		const context = this.combo.getProperty<number>('active');
		if (context <= XFCE_ICON_CHOOSER_CONTEXT_ALL) {
			const path = this.iconChooser.getSelectedPaths()[0];
			const row = path ? this.filterRows[path[0]] : undefined;
			return row ? this.items[row.index].iconName : undefined;
		}
		if (context === XFCE_ICON_CHOOSER_CONTEXT_FILE) {
			const entry = this.fileChooser.getSelectedEntry();
			return entry && !entry.directory && pixbufFormatMatches(entry) ? entry.path : undefined;
		}
		return '';
	}
	// xfce_icon_chooser_dialog_set_icon. A named icon set before the model
	// arrives is applied once setModel has the rows.
	setIcon(icon: string): boolean {
		if (icon.startsWith('/')) {
			if (this.fileChooser.setFilename(icon)) {
				this.combo.setProperty('active', XFCE_ICON_CHOOSER_CONTEXT_FILE);
				return true;
			}
			return false;
		}
		if (!this.items.length) { this.pendingIcon = icon; return false; }
		const index = this.items.findIndex(item => item.iconName === icon || item.otherNames?.includes(icon));
		if (index < 0) return false;
		let row = this.filterRows.findIndex(r => r.index === index);
		if (row < 0) {
			this.combo.setProperty('active', this.items[index].context);
			row = this.filterRows.findIndex(r => r.index === index);
		}
		if (row < 0) return false;
		this.iconChooser.selectPath([row]);
		this.iconChooser.setCursor([row]);
		return true;
	}
	override dispose(): void {
		if (this.filterTimeout !== undefined) clearTimeout(this.filterTimeout);
		if (this.requestFrame !== undefined) cancelAnimationFrame(this.requestFrame);
		super.dispose();
	}
}

// g_utf8_normalize (G_NORMALIZE_ALL) then g_utf8_casefold; the upper then
// lower case round trip gives the full folds (ß to ss) toLowerCase lacks
function casefold(text: string): string {
	return text.normalize('NFKC').toUpperCase().toLowerCase();
}

// xfce_icon_chooser_dialog_new: title, transient parent's modality, buttons
export function xfceIconChooserDialogNew(title: string, parentModal: boolean | undefined, buttons: readonly [string, number][]): XfceIconChooserDialog {
	const dialog = new XfceIconChooserDialog({ title, visible: true, ...(parentModal !== undefined ? { modal: parentModal } : {}) });
	for (const [label, response] of buttons) dialog.addButton(label, response);
	return dialog;
}
