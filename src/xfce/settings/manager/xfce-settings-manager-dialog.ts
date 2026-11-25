// xfce4-settings/xfce4-settings-manager/xfce-settings-manager-dialog.c
// Upstream aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// Copyright (c) 2008 Brian Tarricone, Jannis Pohlmann; 2012 Nick Schermer.
// SPDX-License-Identifier: GPL-2.0-only
//
// Worker/model half, in upstream function order. Widget callbacks are in
// xfce-settings-manager-dialog.view.ts. GObject class_init and reference
// management are replaced by the TS class and explicit subscriptions.
// remove_socket, go_back, plug_added, plug_removed and the socket branch of
// spawn are X11-only; Broadway, like this port, launches separate dialogs.
// The libxfce4ui help confirmation and exact Unicode casefold are pending.
// Window-size persistence is modeled here; the view needs WM state metadata.

import type { DesktopEntry, MenuTree, PlatformServices, Unsubscribe } from '../../../vgtk/platform';
import type { CloneValue } from '../../../vgtk/shell';

export const TEXT_WIDTH = 128;
export const ICON_WIDTH = 48;
export const SETTINGS_MENU = 'menus/xfce-settings-manager.menu';
export const MENUFILE = '/etc/xdg/' + SETTINGS_MENU;

type Services = Pick<PlatformServices, 'xfconf' | 'garcon' | 'icons' | 'launcher' | 'fs' | 'env'>;
export type DialogItem = {
	id: string; name: string; iconUrl: string; tooltip: string; filterText: string;
};
export type DialogCategory = { id: string; name: string; items: DialogItem[] };
type Row = { item: DialogItem; entry: DesktopEntry; directory: string };
export type WindowSize = { width: number; height: number; maximized: boolean; fullscreen: boolean };
type Send = (type: string, payload?: CloneValue) => void;

function normalize(text: string): string {
	// GLib uses canonical decomposition followed by Unicode case folding.
	// JS has no casefold method. This covers common expansions explicitly.
	return text.normalize('NFD').toLowerCase().replace(/\u00df/g, 'ss').replace(/\u03c2/g, '\u03c3');
}

export class XfceSettingsManagerDialog {
	private readonly channel;
	private categories: DialogCategory[] = [];
	private store: Row[] = [];
	private filterText: string | null = null;
	private subscriptions: Unsubscribe[] = [];
	private reloadGeneration = 0;
	private disposed = false;
	private menuPath = MENUFILE;
	private iconReleases: string[] = [];
	width = 640;
	height = 500;

	constructor(private readonly services: Services, private readonly send: Send) {
		this.channel = services.xfconf.channel('xfce4-settings-manager');
	}

	// C 180-286: xfce_settings_manager_dialog_init, worker operations.
	async init(): Promise<void> {
		const env = this.services.env;
		const home = env.XDG_CONFIG_HOME || (env.HOME ? env.HOME + '/.config' : '');
		const roots = [home, ...(env.XDG_CONFIG_DIRS || '/etc/xdg').split(':')].filter(root => root.startsWith('/'));
		for (const root of roots) {
			const path = root.replace(/\/$/, '') + '/' + SETTINGS_MENU;
			try {
				if (!(await this.services.fs.stat(path)).directory) { this.menuPath = path; break; }
			} catch { /* resource lookup continues */ }
		}
		this.width = await this.channel.getProperty<number>('/last/window-width', 640) ?? 640;
		this.height = await this.channel.getProperty<number>('/last/window-height', 500) ?? 500;
		this.subscriptions.push(this.services.garcon.subscribe(() => { void this.menuReload(); }));
		this.subscriptions.push(this.services.icons.subscribe(() => { void this.menuReload(); }));
		await this.menuReload();
	}

	// C 290-308.
	finalize(): void {
		this.disposed = true;
		this.reloadGeneration++;
		for (const unsubscribe of this.subscriptions.splice(0)) unsubscribe();
		for (const id of this.iconReleases.splice(0)) this.services.fs.releaseUrl(id);
		this.store = [];
		this.categories = [];
	}

	// C 357-400.
	async response(responseId: number, size?: WindowSize): Promise<void> {
		if (responseId === -1) return; // GTK_RESPONSE_NONE
		if (responseId === -11) { // GTK_RESPONSE_HELP
			await this.services.launcher.openUri('https://docs.xfce.org/xfce/xfce4-settings/start');
		} else if (size && !size.maximized && !size.fullscreen) {
			await this.channel.setProperty('/last/window-width', Math.trunc(size.width), 'i');
			await this.channel.setProperty('/last/window-height', Math.trunc(size.height), 'i');
		}
	}

	// C 651-704.
	entryChanged(text: string): void {
		const filterText = text === '' ? null : normalize(text);
		if (this.filterText !== filterText) {
			this.filterText = filterText;
			this.publish();
		}
		// The C equal-filter branch clears its internal pointer without
		// refiltering. Keep the applied filter stable across identical input.
	}

	// C 708-776: Escape is local text editing; Return uses the filtered model.
	async entryKeyPress(key: string): Promise<boolean> {
		if (key !== 'Enter') return false;
		const visible = this.visibleCategories().flatMap(category => category.items);
		if (visible.length === 1) await this.itemActivated(visible[0].id);
		else if (visible.length > 1) this.send('focus-item', visible[0].id);
		return true;
	}

	// C 820-922: non-X11 branch. Launcher handles desktop entry field codes,
	// startup notification and guest argv routing. Never evaluate Exec as shell.
	async spawn(entry: DesktopEntry): Promise<void> {
		try {
			await this.services.launcher.launch(entry);
		} catch (error) {
			this.send('error', 'Unable to start "' + (entry.exec ?? entry.name) + '": ' + String(error));
		}
	}

	// C 926-945.
	async itemActivated(id: string): Promise<void> {
		const row = this.store.find(row => row.item.id === id);
		if (row) await this.spawn(row.entry);
	}

	// C 949-975.
	filterCategory(row: Row, category: DialogCategory): boolean {
		return row.directory === category.id && (this.filterText === null || row.item.filterText.includes(this.filterText));
	}

	// C 1151-1178: recursively collect the visible entries within one category.
	menuCollect(menu: MenuTree, items: DesktopEntry[]): void {
		for (const node of menu.children) {
			if (node.kind === 'item') {
				const entry = node.entry;
				if (!entry.hidden && !entry.noDisplay) items.unshift(entry);
			} else if (node.kind === 'menu') this.menuCollect(node, items);
		}
	}

	// C 1182-1188.
	menuSort(a: DesktopEntry, b: DesktopEntry): number {
		return a.name.localeCompare(b.name);
	}

	// C 1192-1311.
	async menuReload(): Promise<void> {
		const generation = ++this.reloadGeneration;
		const releases: string[] = [];
		try {
			const menu = await this.services.garcon.load(this.menuPath);
			const categories: DialogCategory[] = [];
			const store: Row[] = [];
			for (const element of menu.children) {
				if (element.kind !== 'menu') continue;
				const items: DesktopEntry[] = [];
				this.menuCollect(element, items);
				if (!items.length) continue;
				items.sort((a, b) => this.menuSort(a, b));
				const category: DialogCategory = { id: element.id, name: element.name, items: [] };
				for (const entry of items) {
					const filterText = normalize(entry.name + '\n' + (entry.comment ?? '(null)') + '\n' + entry.keywords.join(''));
					let iconUrl = '';
					if (entry.icon) {
						const icon = await this.services.icons.lookup(entry.icon, ICON_WIDTH).catch(() => undefined);
						if (icon) iconUrl = icon.url;
						else if (entry.icon.startsWith('/')) {
							const file = await this.services.fs.openUrl(entry.icon).catch(() => undefined);
							if (file) { iconUrl = file.url; releases.push(file.releaseId); }
						}
					}
					const item: DialogItem = { id: entry.id, name: entry.name, tooltip: entry.comment ?? '', iconUrl, filterText };
					store.push({ item, entry, directory: category.id });
					category.items.push(item);
				}
				categories.push(category);
			}
			if (this.disposed || generation !== this.reloadGeneration) return;
			for (const id of this.iconReleases.splice(0)) this.services.fs.releaseUrl(id);
			this.iconReleases = releases.splice(0);
			this.store = store;
			this.categories = categories;
			this.publish();
		} catch (error) {
			if (!this.disposed && generation === this.reloadGeneration) this.send('error', 'Failed to load menu: ' + String(error));
		} finally {
			for (const id of releases) this.services.fs.releaseUrl(id);
		}
	}

	// C 1322-1358.
	async showDialog(dialogName: string): Promise<boolean> {
		const name = dialogName + '.desktop';
		const row = this.store.find(row => row.entry.id === name);
		if (!row) return false;
		await this.spawn(row.entry);
		return true;
	}

	visibleCategories(): DialogCategory[] {
		return this.categories.map(category => ({
			id: category.id, name: category.name,
			items: this.store.filter(row => this.filterCategory(row, category)).map(row => row.item),
		})).filter(category => category.items.length > 0);
	}

	publish(): void {
		if (!this.disposed) this.send('categories', this.visibleCategories());
	}
}
