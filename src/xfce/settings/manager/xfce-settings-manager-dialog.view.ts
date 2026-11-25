// xfce4-settings/xfce4-settings-manager/xfce-settings-manager-dialog.c
// Upstream aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// Copyright (c) 2008 Brian Tarricone, Jannis Pohlmann; 2012 Nick Schermer.
// SPDX-License-Identifier: GPL-2.0-only
//
// View half. The category model and settings writes are in the worker.
// X11 socket viewport, plug_added/removed, remove_socket and go_back are
// skipped: the non-X11 upstream branch launches separate toplevels.
// queue_resize/check_resize are delegated to vgtk layout. Exact hover icon
// highlighting, keynav_failed, scroll_to_item, focus cursor, tooltip and
// single-click behavior depend on the requested GtkIconView API.
// Normal window close geometry needs WM state/lifecycle integration.

import {
	GtkBox, GtkDialog, GtkIconView, GtkLabel, GtkListStore, GtkScrolledWindow,
	GtkSearchEntry, GtkSeparator, GtkViewport, type ViewContext, type ViewProgram,
} from '../../../vgtk';
import type { DialogCategory } from './xfce-settings-manager-dialog';
import { ICON_WIDTH, TEXT_WIDTH } from './xfce-settings-manager-dialog';

const COLUMN_NAME = 0;
const COLUMN_GICON = 1;
const COLUMN_TOOLTIP = 2;
const COLUMN_MENU_ITEM = 3;
const COLUMN_MENU_DIRECTORY = 4;
const COLUMN_FILTER_TEXT = 5;
const N_COLUMNS = 6;

type CategoryView = { id: string; box: GtkBox; iconview: GtkIconView; model: GtkListStore };

export function createView(context: ViewContext): ViewProgram {
	// C 180-286: xfce_settings_manager_dialog_init.
	const dialog = new GtkDialog({ title: 'Settings', visible: true, decorated: false });
	dialog.element.style.width = '100%';
	dialog.element.style.height = '100%';
	dialog.element.style.display = 'flex';
	dialog.element.style.flexDirection = 'column';
	const buttonClose = dialog.addButton('Close', -7);
	const buttonBack = dialog.addButton('All Settings', -1);
	const buttonHelp = dialog.addButton('Help', -11);
	buttonBack.setSensitive(false);
	buttonClose.setProperty('tooltip-text', 'Close');

	const filterBar = new GtkBox({ orientation: 'horizontal', visible: true, 'margin-top': 4, 'margin-end': 5, halign: 'end' });
	const filterEntry = new GtkSearchEntry({ visible: true });
	filterBar.packStart(filterEntry, true, false);
	const content = dialog.getContentArea();
	content.element.style.minHeight = '0';
	content.packStart(filterBar, false, true);

	const categoryScroll = new GtkScrolledWindow({
		'hscrollbar-policy': 'never', 'vscrollbar-policy': 'automatic', visible: true,
		'margin-top': 6, 'margin-bottom': 6, 'margin-start': 6, 'margin-end': 6,
	});
	categoryScroll.element.style.flexShrink = '1';
	content.packStart(categoryScroll, true, true);
	categoryScroll.element.style.flexShrink = '1';

	const categoryViewport = new GtkViewport({ visible: true });
	categoryScroll.add(categoryViewport);
	const categoryBox = new GtkBox({
		orientation: 'vertical', spacing: 6, visible: true,
		'margin-top': 6, 'margin-bottom': 6, 'margin-start': 6, 'margin-end': 6,
	});
	categoryViewport.add(categoryBox);
	categoryBox.setSizeRequest(TEXT_WIDTH + ICON_WIDTH + 5 * 6, -1);

	const categories = new Map<string, CategoryView>();
	let errorDialog: GtkDialog | undefined;

	// C 312-353: style_updated, set_hover_style. GTK palette comes from vgtk.
	categoryViewport.addCssClass('view');
	categoryViewport.addCssClass('xfceiconview');
	const css = document.createElement('style');
	css.textContent = '.xfceiconview.view .g-cell:hover { box-shadow: inset 0 -1px 1px currentColor; border-left: 1px solid transparent; border-right: 1px solid transparent; }';
	dialog.element.append(css);

	// C 357-400: response.
	dialog.connect('response', (_sender, response) => {
		if (response === -1) return;
		if (response === -11) context.send('help');
		else context.requestClose();
	});
	dialog.connect('delete-event', () => { context.requestClose(); return true; });
	buttonHelp.setProperty('tooltip-text', 'Help');

	// C 651-776: entry_changed and entry_key_press.
	filterEntry.connect('changed', () => context.send('filter', filterEntry.getText()));
	filterEntry.connect('key-press-event', (_sender, value) => {
		const event = value as KeyboardEvent;
		if (event.key === 'Escape' && filterEntry.getText() !== '') {
			filterEntry.setText('');
			return true;
		}
		if (event.key === 'Enter') {
			context.send('entry-key', 'Enter');
			return true;
		}
		return false;
	});

	// C 926-945: item_activated.
	function itemActivated(category: CategoryView, path: number[]): void {
		const iter = category.model.getIter(path);
		if (iter) context.send('activate', category.model.get<string>(iter, COLUMN_MENU_ITEM));
	}

	// C 1058-1147: add_category.
	function addCategory(data: DialogCategory): CategoryView {
		const box = new GtkBox({ orientation: 'vertical', visible: true });
		categoryBox.packStart(box, false, true);
		const label = new GtkLabel({ label: data.name, visible: true, halign: 'start', valign: 'center' });
		label.element.style.fontWeight = 'bold';
		box.packStart(label, false, true);
		box.packStart(new GtkSeparator({ orientation: 'horizontal', visible: true }), false, true);
		const model = new GtkListStore(Array.from({length: N_COLUMNS}, () => 'string'));
		const iconview = new GtkIconView({
			model, visible: true, 'item-orientation': 'horizontal', 'item-width': TEXT_WIDTH + ICON_WIDTH,
			'text-column': COLUMN_NAME, 'pixbuf-column': COLUMN_GICON, 'pixbuf-size': ICON_WIDTH,
			'tooltip-column': COLUMN_TOOLTIP, 'single-click': true, 'row-spacing': 6, 'column-spacing': 6,
		});
		box.add(iconview);
		const category = { id: data.id, box, iconview, model };
		iconview.connect('item-activated', (_sender, path) => itemActivated(category, path as number[]));
		categories.set(data.id, category);
		return category;
	}

	// C 1192-1311: menu_reload. The worker sends the ordered, filtered rows.
	function menuReload(data: DialogCategory[]): void {
		for (const category of categories.values()) {
			category.box.destroy();
			category.model.dispose();
		}
		categories.clear();
		for (const entry of data) {
			const category = addCategory(entry);
			for (const item of entry.items) category.model.append([
				item.name, item.iconUrl, item.tooltip, item.id, entry.id, item.filterText,
			]);
		}
	}

	function showError(message: string): void {
		errorDialog?.destroy();
		errorDialog = new GtkDialog({ title: 'Settings', visible: true, modal: true });
		errorDialog.getContentArea().add(new GtkLabel({ label: message, wrap: true, visible: true }));
		errorDialog.addButton('Close', -7);
		errorDialog.connect('response', () => { errorDialog?.destroy(); errorDialog = undefined; });
		context.root.append(errorDialog.element);
		errorDialog.present();
	}

	context.root.append(dialog.element);
	dialog.show();
	filterEntry.grabFocus();
	context.send('ready');

	return {
		receive({ type, payload }) {
			if (type === 'categories' && Array.isArray(payload)) menuReload(payload as DialogCategory[]);
			else if (type === 'focus-item' && typeof payload === 'string') {
				for (const category of categories.values()) {
					const iter = category.model.getRows().find(iter => category.model.get(iter, COLUMN_MENU_ITEM) === payload);
					if (iter) {
						category.iconview.selectPath(category.model.getPath(iter));
						category.iconview.grabFocus();
						break;
					}
				}
			} else if (type === 'error' && typeof payload === 'string') showError(payload);
		},
		dispose() {
			errorDialog?.destroy();
			for (const category of categories.values()) category.model.dispose();
			categories.clear();
			dialog.destroy();
		},
	};
}
