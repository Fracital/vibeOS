// xfce4-appfinder src/appfinder-window.c and src/appfinder-private.h, 1ce6be94.
// Copyright (C) 2011 Nick Schermer <nick@xfce.org>, GPL-2.0-or-later.
// DOM-free decisions of the main window view: key dispatch, popup menu tree,
// confirmation text and icon view geometry.
// appfinder.view.ts applies them to vgtk widgets; tests/window.test.cjs checks them.

// appfinder-private.h icon names.
export const iconNames = {
	favoriteNew: 'bookmark-new-symbolic',
	clear: 'edit-clear-symbolic',
	delete: 'edit-delete-symbolic',
	dialogError: 'dialog-error-symbolic',
	edit: 'document-properties-symbolic',
	execute: 'system-run-symbolic',
	find: 'edit-find-symbolic',
	goDown: 'go-down-symbolic',
	goUp: 'go-up-symbolic',
	preferences: 'preferences-system-symbolic',
	revert: 'document-revert-symbolic',
	remove: 'list-remove-symbolic',
} as const;

// appfinder-model.h XfceAppfinderIconSize and its defaults.
export const iconSize = { smallest: 0, smaller: 1, small: 2, normal: 3, large: 4, larger: 5, largest: 6, defaultCategory: 1, defaultItem: 2, size48: 3 } as const;

// gdk/gdkkeysyms.h values read by appfinder-window.c.
export const keys = {
	Escape: 0xff1b, Tab: 0xff09, Return: 0xff0d, BackSpace: 0xff08, Delete: 0xffff,
	Home: 0xff50, End: 0xff57, Page_Up: 0xff55, Page_Down: 0xff56, Insert: 0xff63,
	Left: 0xff51, Up: 0xff52, Right: 0xff53, Down: 0xff54,
	Shift_L: 0xffe1, Shift_R: 0xffe2, Control_L: 0xffe3, Control_R: 0xffe4, Alt_L: 0xffe9, Alt_R: 0xffea,
	KP_Add: 0xffab, KP_Subtract: 0xffad, KP_0: 0xffb0,
	plus: 0x2b, minus: 0x2d, 0: 0x30, 1: 0x31, 2: 0x32,
	F: 0x46, L: 0x4c, N: 0x4e, P: 0x50, f: 0x66, l: 0x6c, n: 0x6e, p: 0x70,
} as const;

export interface KeyLike {
	key: string;
	keyCode?: number;
	which?: number;
	ctrlKey: boolean;
	altKey: boolean;
	shiftKey: boolean;
}

// public/native/session/broadway.js specialKeyTable: the keyvals the wasm
// GTK receives for these keyCodes on keydown, whatever the modifiers.
const broadwaySpecial: Record<number, number> = {
	8: 0xff08, 13: 0xff0d, 9: 0xff09, 27: 0xff1b, 46: 0xffff, 36: 0xff50, 35: 0xff57,
	33: 0xff55, 34: 0xff56, 45: 0xff63, 37: 0xff51, 38: 0xff52, 39: 0xff53, 40: 0xff54,
	16: 0xffe1, 17: 0xffe3, 18: 0xffe9,
	112: 0xffbe, 113: 0xffbf, 114: 0xffc0, 115: 0xffc1, 116: 0xffc2, 117: 0xffc3,
	118: 0xffc4, 119: 0xffc5, 120: 0xffc6, 121: 0xffc7, 122: 0xffc8, 123: 0xffc9,
};
const broadwaySymbols: Record<number, number> = {
	186: 59, 187: 61, 188: 44, 109: 45, 189: 45, 190: 46, 191: 47, 192: 96, 219: 91, 220: 92, 221: 93, 222: 39,
};
const broadwayShifted: Record<number, number> = {
	48: 41, 49: 33, 50: 64, 51: 35, 52: 36, 53: 37, 54: 94, 55: 38, 56: 42, 57: 40, 59: 58, 61: 43,
	44: 60, 45: 95, 46: 62, 47: 63, 96: 126, 91: 123, 92: 124, 93: 125, 39: 34,
};

// broadway.js getKeysymSpecial and getKeysym. The wasm GTK reads keyvals from
// keyCode when Ctrl or Alt is held, so Ctrl+KP_Add arrives as GDK_KEY_k and
// Ctrl+= as GDK_KEY_equal. Without Ctrl or Alt the translated character is
// used. Returns undefined for keydowns broadway never forwards (a lone Meta).
export function keyval(event: KeyLike): number | undefined {
	const code = event.keyCode ?? 0;
	if (code in broadwaySpecial) return broadwaySpecial[code];
	if (!event.ctrlKey && !event.altKey) {
		const point = [...event.key].length === 1 ? event.key.codePointAt(0)! : undefined;
		if (point === undefined) return undefined;
		// broadway.js unicodeTable maps the rest of Unicode to 0x1000000 + code point.
		return point > 255 && point < 0xff00 ? 0x1000000 + point : point;
	}
	let sym = event.which && event.which > 0 ? event.which : code;
	sym = broadwaySymbols[sym] ?? sym;
	if (event.shiftKey) sym = broadwayShifted[sym] ?? sym;
	else if (sym >= 65 && sym <= 90) sym += 32;
	return sym;
}

export const navigation = { none: 0, next: 1, previous: 2 } as const;
export type Navigation = typeof navigation[keyof typeof navigation];

// xfce_appfinder_get_navigation_key
export function navigationKey(value: number | undefined, ctrl: boolean): Navigation {
	if (value === keys.Down) return navigation.next;
	if (value === keys.Up) return navigation.previous;
	if (ctrl) {
		if (value === keys.n || value === keys.N) return navigation.next;
		if (value === keys.p || value === keys.P) return navigation.previous;
	}
	return navigation.none;
}

export type WindowKeyAction =
	| { type: 'destroy' }
	| { type: 'focus-entry' }
	| { type: 'icon-view'; value: boolean }
	| { type: 'icon-size'; value: number };

// xfce_appfinder_window_key_press_event, which runs before the GtkWindow class
// handler. Ctrl+0 sets the initial value of icon_size, DEFAULT_ITEM.
export function windowKeyAction(value: number | undefined, ctrl: boolean, current: number): WindowKeyAction | undefined {
	if (value === keys.Escape) return { type: 'destroy' };
	if (!ctrl) return undefined;
	switch (value) {
		case keys.l: return { type: 'focus-entry' };
		case keys[1]:
		case keys[2]: return { type: 'icon-view', value: value === keys[1] };
		case keys.plus:
		case keys.minus:
		case keys.KP_Add:
		case keys.KP_Subtract: {
			let size = current;
			if (value === keys.plus || value === keys.KP_Add) {
				if (size < iconSize.largest) size++;
			} else if (size > iconSize.smallest) size--;
			return { type: 'icon-size', value: size };
		}
		case keys[0]:
		case keys.KP_0: return { type: 'icon-size', value: iconSize.defaultItem };
	}
	return undefined;
}

export type EntryKeyAction =
	| { type: 'pass' }
	| { type: 'swallow' }
	| { type: 'expand' }
	| { type: 'collapse' }
	| { type: 'focus-view'; cursor?: number };

// xfce_appfinder_window_entry_key_press_event. selected is the selected row
// of a list view (view_get_selected_path); an icon view only takes focus.
export function entryKeyAction(value: number | undefined, ctrl: boolean, expanded: boolean, grabbed: boolean,
	treeView: boolean, selected: number | undefined): EntryKeyAction {
	// don't tab to the close button
	if (value === keys.Tab && !expanded && grabbed) return { type: 'swallow' };
	const key = navigationKey(value, ctrl);
	if (key === navigation.none) return { type: 'pass' };
	if (!expanded) {
		// the completion popup owns navigation while it holds the pointer grab
		if (grabbed) return { type: 'pass' };
		return key === navigation.next ? { type: 'expand' } : { type: 'pass' };
	}
	if (key === navigation.next) {
		return treeView && selected !== undefined ? { type: 'focus-view', cursor: selected + 1 } : { type: 'focus-view' };
	}
	return { type: 'collapse' };
}

export type TreeviewKeyAction =
	| { type: 'pass' }
	| { type: 'sidepane' }
	| { type: 'cursor'; row: number }
	| { type: 'entry-pass' }
	| { type: 'redirect' }
	| { type: 'view' };

// xfce_appfinder_window_treeview_key_press_event for the item list view
// (view) or the category pane (sidepane). selected is the selected row.
export function treeviewKeyAction(widget: 'view' | 'sidepane', value: number | undefined, ctrl: boolean,
	selected: number | undefined): TreeviewKeyAction {
	if (widget === 'sidepane') return value === keys.Right ? { type: 'view' } : { type: 'pass' };
	if (value === keys.Control_L || value === keys.Control_R || value === keys.Shift_L || value === keys.Shift_R ||
		value === keys.Alt_L || value === keys.Alt_R || value === keys.Right) return { type: 'pass' };
	if (value === keys.Left) return { type: 'sidepane' };
	const key = navigationKey(value, ctrl);
	if (selected !== undefined && key === navigation.next) return { type: 'cursor', row: selected + 1 };
	if (selected !== undefined && key === navigation.previous) {
		// gtk_tree_path_prev fails on the first row
		return selected > 0 ? { type: 'cursor', row: selected - 1 } : { type: 'entry-pass' };
	}
	return { type: 'redirect' };
}

export interface MenuRow {
	title: string;
	uri: string;
	favorite: boolean;
	actions: readonly { id: string; name: string }[];
}
export type MenuCommand = 'favorite' | 'launch' | 'edit' | 'revert' | 'hide';
export type MenuEntry =
	| { kind: 'separator' }
	| { kind: 'item'; label: string; icon: string; sensitive: boolean; mnemonic: boolean; command?: MenuCommand; action?: string };

// xfce_appfinder_window_popup_menu. A custom command has no URI and gets no
// menu. saveLocation is xfce_resource_save_location (DATA, "applications/").
export function popupMenuEntries(row: MenuRow, saveLocation: string): MenuEntry[] | undefined {
	if (!row.uri) return undefined;
	const local = row.uri.startsWith('file://');
	const entries: MenuEntry[] = [{ kind: 'item', label: row.title, icon: '', sensitive: false, mnemonic: false }, { kind: 'separator' }];
	for (const action of row.actions) entries.push({ kind: 'item', label: action.name, icon: '', sensitive: true, mnemonic: true, action: action.id });
	if (row.actions.length) entries.push({ kind: 'separator' });
	entries.push({
		kind: 'item', label: row.favorite ? 'Remove From Favorites' : 'Add to Favorites',
		icon: row.favorite ? iconNames.remove : iconNames.favoriteNew, sensitive: true, mnemonic: false, command: 'favorite',
	});
	entries.push({ kind: 'separator' });
	entries.push({ kind: 'item', label: 'La_unch', icon: iconNames.execute, sensitive: true, mnemonic: true, command: 'launch' });
	entries.push({ kind: 'item', label: '_Edit', icon: iconNames.edit, sensitive: true, mnemonic: true, command: 'edit' });
	// uri + 7 is still percent-encoded; the C compares it as is
	entries.push({
		kind: 'item', label: '_Revert', icon: iconNames.revert, sensitive: local && row.uri.slice(7).startsWith(saveLocation),
		mnemonic: true, command: 'revert',
	});
	entries.push({ kind: 'item', label: '_Hide', icon: '', sensitive: local, mnemonic: true, command: 'hide' });
	return entries;
}

// xfce_appfinder_window_popup_menu_edit. APPFINDER_WIDGET_XID is 0 without
// GDK_WINDOWING_X11, which the Broadway-only wasm GTK does not define.
export function editCommandLine(uri: string, xid = 0): string {
	return 'xfce-desktop-item-edit --xid=0x' + xid.toString(16) + " '" + uri + "'";
}

export interface ConfirmDialog {
	icon: string;
	primary: string;
	secondary: string;
	cancel: string;
	confirm: string;
	confirmIcon?: string;
}

// xfce_dialog_confirm in libxfce4ui 4.21.9: a dialog-question message dialog
// with a "Cancel" button (GTK_RESPONSE_NO) and a mixed confirm button (YES).
export function revertConfirm(name: string): ConfirmDialog {
	return {
		icon: 'dialog-question', cancel: 'Cancel', confirm: 'Confirm', confirmIcon: iconNames.revert,
		primary: 'Are you sure you want to revert "' + name + '"?',
		secondary: 'This will permanently remove the custom desktop file from your home directory.',
	};
}

export function hideConfirm(name: string, saveLocation: string): ConfirmDialog {
	return {
		icon: 'dialog-question', cancel: 'Cancel', confirm: '_Hide',
		primary: 'Are you sure you want to hide "' + name + '"?',
		secondary: 'To unhide the item you have to manually remove the desktop file from "' + saveLocation +
			'" or open the file in the same directory and remove the line "Hidden=true".',
	};
}

export interface ItemWidth { orientation: 'vertical' | 'horizontal'; padding: number; width: number; ellipsize: 'none' | 'end' }

// xfce_appfinder_window_set_item_width
export function itemWidth(size: number, textBesideIcons: boolean): ItemWidth {
	const table: [number, number][] = [[2, 16 * 3.75], [2, 24 * 3], [4, 32 * 2.5], [4, 48 * 2], [6, 64 * 1.5], [6, 96 * 1.75], [6, 128 * 1.25]];
	const [padding, base] = table[size] ?? [0, 0];
	// width is a gint, so the fractional products truncate
	let width = Math.trunc(base);
	if (textBesideIcons) width *= 2;
	return { orientation: textBesideIcons ? 'horizontal' : 'vertical', padding, width, ellipsize: textBesideIcons ? 'end' : 'none' };
}

export interface IconCellAlignment {
	pixbufXalign: number; pixbufYalign: number;
	textXalign: number; textYalign: number; textAlignment: 'center' | 'left';
}

// gtk_icon_view_set_item_orientation resets the renderers (gtkiconview.c
// update_pixbuf_cell, update_text_cell); set_item_width then sets yalign 0.5
// on every renderer in horizontal mode to "work around the yalign = 0.0 gtk uses".
export function iconCellAlignment(orientation: ItemWidth['orientation']): IconCellAlignment {
	return orientation === 'vertical'
		? { pixbufXalign: 0.5, pixbufYalign: 1, textXalign: 0.5, textYalign: 0, textAlignment: 'center' }
		: { pixbufXalign: 0, pixbufYalign: 0.5, textXalign: 0, textYalign: 0.5, textAlignment: 'left' };
}

// appfinder-window.c target_list
export const dragTargets = [{ target: 'text/uri-list', flags: 0, info: 0 }] as const;

export type DragBeginIcon = { kind: 'surface' } | { kind: 'name'; name: string } | { kind: 'none' };

// xfce_appfinder_window_drag_begin: the selected row's ICON_LARGE surface,
// which a custom command (no menu item) does not have, so GTK keeps its
// default icon; without a selection the dialog-error icon.
export function dragBeginIcon(selected: { desktop: boolean } | undefined): DragBeginIcon {
	if (!selected) return { kind: 'name', name: iconNames.dialogError };
	return selected.desktop ? { kind: 'surface' } : { kind: 'none' };
}

// xfce_appfinder_window_drag_data_get: gtk_selection_data_set_uris with the
// selected row's URI column, which is NULL for a custom command.
export function dragUris(selected: { uri: string } | undefined): string[] | undefined {
	if (!selected) return undefined;
	return selected.uri ? [selected.uri] : [];
}

// appfinder-window.c geometry defaults.
export const defaultWindowWidth = 580;
export const defaultWindowHeight = 422;
export const defaultPanedPosition = 180;
export const collapsedHeight = 80;
