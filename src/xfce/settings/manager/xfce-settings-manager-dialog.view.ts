// xfce4-settings/xfce4-settings-manager/xfce-settings-manager-dialog.c
// Upstream aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// Copyright (c) 2008 Brian Tarricone, Jannis Pohlmann; 2012 Nick Schermer.
// SPDX-License-Identifier: GPL-2.0-only
//
// View half. The category model and settings writes are in the worker.
// X11 socket viewport, plug_added/removed, remove_socket and go_back are
// skipped: the non-X11 upstream branch launches separate toplevels.
// queue_resize/check_resize are delegated to vgtk layout.
// The XfceIconView key bindings (move-cursor with keynav-failed,
// activate-cursor-item on space, toggle-cursor-item, unselect-all,
// start-interactive-search), the cursor and item row/column getters and
// GTK tooltips come from vgtk's GtkIconView; the handlers below use them
// when vgtk provides them (XfceIconViewApi).

import {
	GtkBox, GtkDialog, GtkIconView, GtkImage, GtkLabel, GtkListStore, GtkScrolledWindow,
	GtkSearchEntry, GtkSeparator, GtkViewport, type GtkButton, type TreeIter, type TreePath,
	type ViewContext, type ViewProgram,
} from '../../../vgtk';
import { runXfceMessageDialog, xfceMessageDialogNew } from '../../libxfce4ui/xfce-dialogs.view.ts';
import type { CategoryFilter, DialogCategory, DialogItem, XfceDialogMessage } from './xfce-settings-manager-dialog';
import { BUTTON_ICON_SIZE, ICON_WIDTH, TEXT_WIDTH } from './xfce-settings-manager-dialog';

const COLUMN_NAME = 0;
const COLUMN_GICON = 1;
const COLUMN_TOOLTIP = 2;
const COLUMN_MENU_ITEM = 3;
const COLUMN_MENU_DIRECTORY = 4;
const COLUMN_FILTER_TEXT = 5;
const N_COLUMNS = 6;

/** xfce_icon_view_get_cursor, _get_item_row and _get_item_column. */
interface XfceIconViewApi {
	getCursor(): TreePath | undefined;
	getItemRow(path: TreePath): number;
	getItemColumn(path: TreePath): number;
}
type IconView = GtkIconView & Partial<XfceIconViewApi>;

type CategoryView = {
	id: string; box: GtkBox; iconview: IconView; model: GtkListStore;
	items: DialogItem[]; rows: Map<string, TreeIter>; cursor?: TreeIter;
};

// ui/titled.c xfce_titled_dialog_add_button: gtk_button_new_with_label with
// gtk_button_set_use_underline (TRUE), packed in the action area; HELP goes
// to the secondary group (vgtk GtkDialog does that for -11).
function addTitledButton(dialog: GtkDialog, text: string, response: number): GtkButton {
	const button = dialog.addButton(text, response);
	button.setUseUnderline(true);
	return button;
}

export function createView(context: ViewContext): ViewProgram {
	// C 180-286: xfce_settings_manager_dialog_init.
	const dialog = new GtkDialog({ title: 'Settings', visible: true, decorated: false });
	dialog.addCssClass('xfce-settings-manager-dialog');
	dialog.element.style.width = '100%';
	dialog.element.style.height = '100%';
	dialog.element.style.display = 'flex';
	dialog.element.style.flexDirection = 'column';
	// Help, All Settings, Close; Help is the secondary child at the left end
	const buttonHelp = addTitledButton(dialog, '_Help', -11);
	const buttonBack = addTitledButton(dialog, 'All _Settings', -1);
	buttonBack.setSensitive(false);
	const buttonClose = addTitledButton(dialog, '_Close', -7);
	const buttonImages: [GtkButton, string][] = [[buttonHelp, 'help-browser'], [buttonBack, 'go-previous-symbolic'], [buttonClose, 'window-close-symbolic']];

	const filterBar = new GtkBox({ orientation: 'horizontal', visible: true, 'margin-top': 4, 'margin-end': 5, halign: 'end' });
	const filterEntry = new GtkSearchEntry({ visible: true });
	filterBar.packStart(filterEntry, true, false);
	const content = dialog.getContentArea();
	content.element.style.minHeight = '0';
	content.element.style.minWidth = '0';
	content.packStart(filterBar, false, true);

	// gtk_container_set_border_width (scroll, 6) is drawn as margins:
	// vgtk's scrolled window gadget has no border-width handler
	const categoryScroll = new GtkScrolledWindow({
		'hscrollbar-policy': 'never', 'vscrollbar-policy': 'automatic', 'shadow-type': 'etched-in', visible: true,
		'margin-top': 6, 'margin-bottom': 6, 'margin-start': 6, 'margin-end': 6,
	});
	categoryScroll.element.style.flexShrink = '1';
	categoryScroll.element.style.minHeight = '0';
	categoryScroll.element.style.minWidth = '0';
	content.packStart(categoryScroll, true, true);

	const categoryViewport = new GtkViewport({ visible: true });
	categoryScroll.add(categoryViewport);
	const categoryBox = new GtkBox({ orientation: 'vertical', spacing: 6, visible: true, 'border-width': 6 });
	categoryBox.element.style.minWidth = '0';
	categoryBox.element.style.maxWidth = '100%';
	categoryViewport.add(categoryBox);
	categoryBox.setSizeRequest(TEXT_WIDTH + ICON_WIDTH + 5 * 6, -1);

	const categories = new Map<string, CategoryView>();
	const unmounts = new Set<() => void>();

	// C 312-353: style_updated, set_hover_style. GTK palette comes from vgtk;
	// the pointer cursor is XfceIconView's GDK_HAND2 in single-click mode.
	categoryViewport.addCssClass('view');
	categoryViewport.addCssClass('xfceiconview');
	const css = document.createElement('style');
	css.textContent = '.xfceiconview.view .g-iconview .g-cell { border: 0; border-radius: 3px; cursor: var(--vo-cursor-pointer, pointer); }'
		+ ' .xfceiconview.view .g-iconview .g-cell:hover:not(.selected) { background-color: rgba(128, 128, 128, 0.14); background-color: color-mix(in srgb, currentColor 10%, transparent); }'
		+ ' .xfceiconview.view .g-iconview .g-cell.selected, .xfceiconview.view .g-iconview .g-cell.selected:hover, .xfceiconview.view .g-iconview .g-cell:active { background-color: var(--vgtk-color-theme_selected_bg_color, #5294e2); color: var(--vgtk-color-theme_selected_fg_color, #ffffff); }'
		+ ' .xfceiconview.view .g-iconview .g-cell > span { display: flex; align-items: center; justify-content: flex-start; }'
		+ ' .xfce-settings-manager-dialog .dialog-action-area { padding: 6px 12px 12px 12px; gap: 8px; }'
		+ ' .xfce-settings-manager-dialog .dialog-action-area > button { min-height: 28px; min-width: 72px; padding: 4px 12px; flex: 0 0 auto; }'
		+ ' .xfce-settings-manager-dialog .g-dialog-content { min-width: 0; min-height: 0; }';
	dialog.element.append(css);

	// C 357-400: response. Every response but NONE and HELP saves the size
	// and quits; the size comes with the WM close.
	dialog.connect('response', (_sender, response) => {
		if (response === -1) return;
		if (response === -11) context.send('help');
		else context.requestClose();
	});
	dialog.connect('delete-event', () => { context.requestClose(); return true; });
	// ui/titled.c class_init: Ctrl+W (and Ctrl+Shift+W) emit "close", which
	// sends a delete event
	dialog.connect('key-press-event', (_sender, value) => {
		const event = value as KeyboardEvent;
		if ((event.key === 'w' || event.key === 'W') && event.ctrlKey && !event.altKey && !event.metaKey) {
			context.requestClose();
			return true;
		}
		return false;
	});

	// C 651-776: entry_changed and entry_key_press.
	// gtksearchentry.c gtk_search_entry_init: the edit-find-symbolic primary
	// icon; gtk_search_entry_changed shows the activatable
	// edit-clear-symbolic secondary icon while there is text, and its
	// icon-release (gtk_search_entry_icon_release) clears the text. vgtk's
	// GtkSearchEntry draws no icons, so the manager gives its own entry them.
	filterEntry.setIconFromIconName('primary', 'edit-find-symbolic');
	filterEntry.setIconActivatable('primary', false);
	const searchClearIcon = () => {
		const hasText = filterEntry.getText() !== '';
		filterEntry.setIconFromIconName('secondary', hasText ? 'edit-clear-symbolic' : '');
		filterEntry.setIconActivatable('secondary', hasText);
		filterEntry.setIconSensitive('secondary', hasText);
	};
	filterEntry.connect('icon-release', (_sender, position) => { if (position === 'secondary') filterEntry.setText(''); });
	filterEntry.connect('changed', () => { searchClearIcon(); context.send('filter', filterEntry.getText()); });
	filterEntry.connect('key-press-event', (_sender, value) => {
		const event = value as KeyboardEvent;
		if (event.key === 'Escape') {
			if (filterEntry.getText() !== '') filterEntry.setText('');
			// with an empty entry GtkSearchEntry's stop-search binding
			// consumes Escape, so it never reaches the dialog's close
			return true;
		}
		if (event.key === 'Enter' && event.code !== 'NumpadEnter') {
			context.send('entry-key', 'Return');
			return true;
		}
		return false;
	});

	// gtkadjustment.c gtk_adjustment_clamp_page
	function clampPage(lower: number, upper: number): void {
		const adjustment = categoryScroll.getVadjustment();
		const pageSize = adjustment.getProperty<number>('page-size');
		const min = adjustment.getProperty<number>('lower'), max = adjustment.getProperty<number>('upper');
		lower = Math.max(min, Math.min(lower, max));
		upper = Math.max(min, Math.min(upper, max));
		let value = adjustment.getValue(), changed = false;
		if (value + pageSize < upper) { value = upper - pageSize; changed = true; }
		if (value > lower) { value = lower; changed = true; }
		if (changed) adjustment.setValue(value);
	}

	// C 979-1011: scroll_to_item, with the 56 px row estimate. The
	// allocation is relative to the viewport's scrolled content.
	function scrollToItem(category: CategoryView): void {
		const path = category.iconview.getCursor?.();
		if (!path || !category.iconview.getItemRow) return;
		const row = category.iconview.getItemRow(path);
		const rect = category.iconview.element.getBoundingClientRect();
		const allocation = { y: Math.round(rect.top - categoryViewport.element.getBoundingClientRect().top), height: Math.round(rect.height) };
		const rows = Math.trunc(allocation.height / 56);
		const rowHeight = Math.trunc(allocation.height / Math.max(1, rows));
		clampPage(allocation.y + rowHeight * row, allocation.y + rowHeight * (row + 1));
	}

	function cursorPath(category: CategoryView): TreePath | undefined {
		const path = category.iconview.getCursor?.();
		if (path) return path;
		return category.cursor && category.model.has(category.cursor) ? category.model.getPath(category.cursor) : undefined;
	}

	function setCursor(category: CategoryView, path: TreePath): void {
		category.cursor = category.model.getIter(path);
		category.iconview.setCursor(path);
	}

	// C 433-526: iconview_keynav_failed.
	function keynavFailed(current: CategoryView, direction: string): boolean {
		if (direction !== 'up' && direction !== 'down') return false;
		const list = [...categories.values()];
		let index = list.indexOf(current);
		let next: CategoryView | undefined;
		while (index >= 0 && index < list.length) {
			index += direction === 'down' ? 1 : -1;
			next = list[index];
			if (next?.box.getProperty('visible')) break;
			next = undefined;
		}
		if (!next || !current.iconview.getItemColumn || !next.iconview.getItemColumn) return false;
		const path = cursorPath(current);
		if (!path) return false;
		const colOld = current.iconview.getItemColumn(path);
		let distPrev = 1000, selPath: TreePath | undefined;
		for (const iter of next.model.getRows()) {
			const candidate = next.model.getPath(iter);
			const distNew = Math.abs(next.iconview.getItemColumn(candidate) - colOld);
			if ((direction === 'up' && distNew <= distPrev) || (direction === 'down' && distNew < distPrev)) {
				selPath = candidate;
				distPrev = distNew;
			}
		}
		if (!selPath) return false;
		// move the cursor; grab-focus handles the selection
		setCursor(next, selPath);
		scrollToItem(next);
		next.iconview.grabFocus();
		return true;
	}

	// C 578-604: iconview_focus. Focus moving between the view's own item
	// nodes is not a GTK focus change.
	function iconviewFocus(category: CategoryView, event: FocusEvent, focusIn: boolean): void {
		const element = category.iconview.element;
		if (event.relatedTarget instanceof Node && element.contains(event.relatedTarget)) return;
		if (!focusIn) {
			category.iconview.unselectAll();
			return;
		}
		let path = cursorPath(category);
		if (!path) {
			// a click sets the cursor itself; only keyboard focus on the
			// view defaults it to the first item
			if (event.target !== element) return;
			path = [0];
			setCursor(category, path);
			scrollToItem(category);
		}
		category.iconview.selectPath(path);
	}

	// C 926-945: item_activated.
	function itemActivated(category: CategoryView, path: number[]): void {
		const iter = category.model.getIter(path);
		if (!iter) return;
		category.cursor = iter;
		context.send('activate', category.model.get<string>(iter, COLUMN_MENU_ITEM));
	}

	// C 1058-1147: add_category.
	function addCategory(data: DialogCategory): CategoryView {
		const box = new GtkBox({ orientation: 'vertical', visible: true });
		categoryBox.packStart(box, false, true);
		const label = new GtkLabel({ label: data.name, visible: true, halign: 'start', valign: 'center' });
		label.element.style.fontWeight = 'bold';
		box.packStart(label, false, true);
		box.packStart(new GtkSeparator({ orientation: 'horizontal', visible: true }), false, true);
		const model = new GtkListStore(Array.from({ length: N_COLUMNS }, () => 'string'));
		const iconview: IconView = new GtkIconView({
			model, visible: true, 'item-orientation': 'horizontal', margin: 0, 'single-click-activate': true,
			'item-width': TEXT_WIDTH + ICON_WIDTH, 'text-column': COLUMN_NAME, 'pixbuf-column': COLUMN_GICON,
			'pixbuf-size': ICON_WIDTH, 'text-wrap-width': TEXT_WIDTH, 'text-wrap-mode': 'word',
			'tooltip-column': COLUMN_TOOLTIP, spacing: 6, 'row-spacing': 6, 'column-spacing': 6,
		});
		box.add(iconview);
		const category: CategoryView = { id: data.id, box, iconview, model, items: data.items, rows: new Map() };
		iconview.connect('item-activated', (_sender, path) => itemActivated(category, path as number[]));
		iconview.connect('focus-in-event', (_sender, event) => { iconviewFocus(category, event as FocusEvent, true); return false; });
		iconview.connect('focus-out-event', (_sender, event) => { iconviewFocus(category, event as FocusEvent, false); return false; });
		iconview.connect('keynav-failed', (_sender, direction) => keynavFailed(category, String(direction)));
		// C 1034-1040: start_search
		iconview.connect('start-interactive-search', () => { filterEntry.grabFocus(); return true; });
		// C 1015-1030: key_press_event keeps the cursor item visible once
		// the view's own bindings have handled the key
		iconview.connect('key-press-event', () => { queueMicrotask(() => scrollToItem(category)); return false; });
		categories.set(data.id, category);
		return category;
	}

	// C 1192-1311: menu_reload. The worker sends every category with all
	// of its items; the filter message then fills each filter model.
	function menuReload(data: DialogCategory[]): void {
		for (const category of categories.values()) {
			category.box.destroy();
			category.model.dispose();
		}
		categories.clear();
		for (const entry of data) addCategory(entry);
	}

	// C 677-698: gtk_tree_model_filter_refilter on each category model and
	// the box visibility, in place, so widgets, scroll position, cursor and
	// selection of the remaining rows persist across keystrokes.
	function refilter(state: CategoryFilter[]): void {
		for (const entry of state) {
			const category = categories.get(entry.id);
			if (!category) continue;
			const wanted = new Set(entry.items);
			for (const [id, iter] of category.rows) {
				if (wanted.has(id)) continue;
				category.model.remove(iter);
				category.rows.delete(id);
			}
			let position = 0;
			for (const item of category.items) {
				if (!wanted.has(item.id)) continue;
				if (!category.rows.has(item.id)) category.rows.set(item.id, category.model.insert(position, [
					item.name, item.iconUrl, item.tooltip, item.id, category.id, item.filterText,
				]));
				position++;
			}
			category.box.setVisible(entry.visible);
		}
	}

	// libxfce4ui dialogs the worker runs (xfce_dialog_show_help_with_version's
	// question, xfce_dialog_show_error, the browser failure): built by
	// libxfce4ui's view module, transient for the manager.
	function showXfceDialog(message: XfceDialogMessage): void {
		const { dialog: shown } = xfceMessageDialogNew(message.spec, {
			parent: dialog,
			iconSource: (name, size) => message.icons[name + '@' + size],
			toggled: message.question ? active => context.send('dialog-toggled', { id: message.id, active }) : undefined,
		});
		let unmount: (() => void) | undefined;
		void runXfceMessageDialog(shown, mounted => {
			unmount = context.mountTransient?.(mounted);
			if (unmount) unmounts.add(unmount);
			else context.root.append(mounted.element);
		}).then(response => {
			if (unmount) { unmounts.delete(unmount); unmount(); }
			context.send('dialog-response', { id: message.id, response });
		});
	}

	context.root.append(dialog.element);
	dialog.show();
	filterEntry.grabFocus();
	context.send('ready');

	return {
		receive({ type, payload }) {
			if (type === 'categories' && Array.isArray(payload)) menuReload(payload as DialogCategory[]);
			else if (type === 'filter' && Array.isArray(payload)) refilter(payload as CategoryFilter[]);
			else if (type === 'button-icons' && payload && typeof payload === 'object') {
				const urls = payload as Record<string, string>;
				for (const [button, name] of buttonImages) {
					if (urls[name]) button.setImage(new GtkImage({ 'icon-name': name, 'pixel-size': BUTTON_ICON_SIZE, src: urls[name], visible: true }));
				}
			} else if (type === 'cursor-first' && typeof payload === 'string') {
				// C 763-767: set the cursor; focus-in selects it
				const category = categories.get(payload);
				if (category && category.model.getRows().length) {
					setCursor(category, [0]);
					category.iconview.grabFocus();
				}
			} else if (type === 'xfce-dialog' && payload && typeof payload === 'object') showXfceDialog(payload as unknown as XfceDialogMessage);
		},
		dispose() {
			for (const unmount of unmounts) unmount();
			unmounts.clear();
			for (const category of categories.values()) category.model.dispose();
			categories.clear();
			dialog.destroy();
		},
	};
}
