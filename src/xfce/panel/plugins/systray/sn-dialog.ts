// xfce4-panel e801d6e2, plugins/systray/sn-dialog.c, list store half.
// Copyright (c) 2017 Viktor Odintsev <ninetls@xfce.org>. GPL-2.0-or-later.
// sn_dialog_update_names needs GDesktopAppInfo and the icon theme, so the
// worker builds the rows of items-store and legacy-items-store.
import type { DesktopEntry, IconLookup } from '../../../../vgtk/platform/types.ts';
import { SnItemType, type SnConfig } from './sn-config.ts';

// COLUMN_ICON (as a resolved 16 px GTK_ICON_SIZE_MENU URL), COLUMN_TITLE,
// COLUMN_HIDDEN and COLUMN_TIP (the item name)
export interface SnDialogRow { icon: string; title: string; hidden: boolean; tip: string }

// g_desktop_app_info_search: whole term split into lowercase tokens; an
// entry matches a key when every token is a prefix of a word in it. One
// result group per match category, best first, as GLib orders them
// (Name, Exec, Keywords, GenericName, Comment).
export function gDesktopAppInfoSearch(apps: readonly DesktopEntry[], searchString: string): string[][] {
	const tokens = searchString.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
	if (!tokens.length) return [];
	const words = (text: string | undefined) => (text ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
	const execWords = (exec: string | undefined) => words((exec ?? '').split(/\s+/)[0]?.split('/').at(-1));
	const keys: ((entry: DesktopEntry) => string[])[] = [
		e => words(e.name),
		e => execWords(e.exec),
		e => e.keywords.flatMap(k => words(k)),
		e => words(e.genericName),
		e => words(e.comment),
	];
	const groups: string[][] = keys.map(() => []);
	const seen = new Set<string>();
	keys.forEach((key, category) => {
		for (const entry of apps) {
			if (seen.has(entry.id) || entry.hidden) continue;
			const list = key(entry);
			if (tokens.every(token => list.some(word => word.startsWith(token)))) {
				groups[category].push(entry.id);
				seen.add(entry.id);
			}
		}
	});
	return groups.filter(group => group.length).map(group => group.sort());
}

// g_desktop_app_info_new: NULL for an unknown or Hidden entry
function gDesktopAppInfoNew(apps: readonly DesktopEntry[], desktopId: string): DesktopEntry | undefined {
	return apps.find(entry => entry.id === desktopId && !entry.hidden);
}

export function snDialogAddItem(store: SnDialogRow[], icon: string, name: string, title: string, hidden: boolean): void {
	// insert in the store
	store.push({icon, title, hidden, tip: name});
}

export async function snDialogUpdateNames(config: SnConfig, type: SnItemType, apps: readonly DesktopEntry[], icons: IconLookup, scale: number): Promise<SnDialogRow[]> {
	const store: SnDialogRow[] = [];
	for (const name of config.getKnownItems(type)) {
		let title: string | undefined = name;
		let iconName: string | undefined = name;
		let appInfo = gDesktopAppInfoNew(apps, name + '.desktop');
		if (appInfo === undefined) {
			const desktopIds = gDesktopAppInfoSearch(apps, name);
			if (desktopIds[0] !== undefined) appInfo = gDesktopAppInfoNew(apps, desktopIds[0][0]);
		}
		if (appInfo !== undefined) {
			title = appInfo.name;
			iconName = appInfo.icon;
		}
		// g_file_icon_new for an absolute path, g_themed_icon_new otherwise;
		// the cell renderer uses stock_size 1, GTK_ICON_SIZE_MENU (16 px)
		let icon = '';
		if (iconName) icon = (await icons.lookup(iconName, 16, scale, {gicon: !iconName.startsWith('/')}).catch(() => undefined))?.url ?? '';
		// insert item in the store
		snDialogAddItem(store, icon, name, title ?? '', config.isHidden(type, name));
	}
	return store;
}
