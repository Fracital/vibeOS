// xfdesktop src/xfdesktop-file-icon-manager.c and common/xfdesktop-common.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// GtkMenu as the worker builds it: a MenuItem description tree whose
// activations come back by action id to the connected callback.
import type { MenuItem } from './messages.ts';

/** A GtkMenuItem description with the upstream label details kept. */
export interface XfdesktopMenuItem extends MenuItem {
	/** Upstream label text for gtk_menu_item_set_use_underline items. */
	mnemonic?: string;
	/** The label is Pango markup (gtk_label_set_markup). */
	markup?: boolean;
	/** GIcon of the item image: a themed icon name or an absolute file path. */
	iconName?: string;
	/** gtk_image_set_pixel_size on the item image. */
	pixelSize?: number;
	children?: XfdesktopMenuItem[];
}

// GTK _gtk_label_parse_uline: '__' shows one '_', '_x' marks x as the
// mnemonic and shows x.
export function gtkLabelStripMnemonic(text: string): string {
	let result = '';
	let pendingUline = false;
	for (const ch of text) {
		if (pendingUline) {
			result += ch;
			pendingUline = false;
		} else if (ch === '_') {
			pendingUline = true;
		} else {
			result += ch;
		}
	}
	if (pendingUline) result += '_';
	return result;
}

// g_markup_escape_text, for g_markup_printf_escaped arguments.
export function gMarkupEscapeText(text: string): string {
	return text.replace(/[&<>'"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\'': '&#39;', '"': '&quot;' })[ch]!)
		.replace(/[\x01-\x08\x0b\x0c\x0e-\x1f\x7f-\x84\x86-\x9f]/g, ch => '&#x' + ch.charCodeAt(0).toString(16) + ';');
}

/** The table of activate handlers shared by a menu and its submenus. */
export class XfdesktopMenuActions {
	private readonly handlers = new Map<string, () => void>();
	private nextId = 0;

	constructor(private readonly prefix: string) {}

	add(handler: () => void): string {
		const id = this.prefix + ':' + this.nextId++;
		this.handlers.set(id, handler);
		return id;
	}

	activate(action: string): boolean {
		const handler = this.handlers.get(action);
		if (!handler) return false;
		handler();
		return true;
	}

	clear(): void {
		this.handlers.clear();
	}
}

/** gtk_menu_new: items appended in order, with optional activate handlers. */
export class XfdesktopMenuShell {
	readonly items: XfdesktopMenuItem[] = [];
	/** gtk_menu_set_reserve_toggle_size */
	reserveToggleSize = true;

	constructor(readonly actions: XfdesktopMenuActions) {}

	// gtk_menu_shell_append, with g_signal_connect(mi, "activate", ...).
	append(item: XfdesktopMenuItem, activate?: () => void): XfdesktopMenuItem {
		if (activate) item.action = this.actions.add(activate);
		this.items.push(item);
		return item;
	}

	// gtk_menu_item_set_submenu: the item now opens the submenu instead of
	// activating; the submenu shares this menu's handler table.
	setSubmenu(item: XfdesktopMenuItem): XfdesktopMenuShell {
		const submenu = new XfdesktopMenuShell(this.actions);
		item.kind = 'submenu';
		item.children = submenu.items;
		return submenu;
	}

	// gtk_container_get_children
	getChildren(): readonly XfdesktopMenuItem[] {
		return this.items;
	}
}

// xfdesktop-common.c xfdesktop_menu_create_menu_item_with_mnemonic
export function xfdesktopMenuCreateMenuItemWithMnemonic(name: string, iconName: string | null): XfdesktopMenuItem {
	return {
		kind: 'item', label: gtkLabelStripMnemonic(name), mnemonic: name, sensitive: true,
		...(iconName ? { iconName } : {}),
	};
}

// xfdesktop-common.c xfdesktop_menu_create_menu_item_with_markup
export function xfdesktopMenuCreateMenuItemWithMarkup(name: string, iconName: string | null): XfdesktopMenuItem {
	return { kind: 'item', label: name, markup: true, sensitive: true, ...(iconName ? { iconName } : {}) };
}

// xfdesktop-file-icon-manager.c add_menu_item
// An empty icon name is gtk_image_new_from_icon_name(""), no image.
export function addMenuItem(menu: XfdesktopMenuShell, mnemonicText: string, icon: string | null, activateCallback: (() => void) | null): XfdesktopMenuItem {
	const mi = xfdesktopMenuCreateMenuItemWithMnemonic(mnemonicText, icon);
	return menu.append(mi, activateCallback ?? undefined);
}

// xfdesktop-file-icon-manager.c add_menu_separator
export function addMenuSeparator(menu: XfdesktopMenuShell): void {
	menu.append({ kind: 'separator' });
}

/** Resolve iconName to the url and symbolic fields the view draws. */
export async function resolveMenuIcons(
	items: readonly XfdesktopMenuItem[],
	lookup: (name: string, size: number) => Promise<{ url: string; symbolic: boolean } | undefined>,
): Promise<void> {
	for (const item of items) {
		if (item.iconName && item.url === undefined) {
			const icon = await lookup(item.iconName, item.pixelSize ?? 16);
			if (icon) {
				item.url = icon.url;
				item.symbolic = icon.symbolic;
			}
		}
		if (item.children) await resolveMenuIcons(item.children, lookup);
	}
}
