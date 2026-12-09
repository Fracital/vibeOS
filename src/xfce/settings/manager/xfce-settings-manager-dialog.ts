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
// xfce_dialog_show_help_with_version and xfce_dialog_show_error are
// libxfce4ui's (src/xfce/libxfce4ui/xfce-dialogs.ts); this file is their
// HelpHost, and the view builds the dialogs they describe.

import type { DesktopEntry, MenuTree, PlatformServices, Unsubscribe } from '../../../vgtk/platform';
import type { CloneValue } from '../../../vgtk/shell';
import { errorDialogSpec, showHelpWithVersion, type HelpHost, type HelpRequest, type XfceMessageDialogSpec } from '../../libxfce4ui/xfce-dialogs.ts';
import { garconMenuItemGetElementVisible } from './garcon-menu-item';
import { gFilenameToUri } from './gconvert';
import type { GLogLevel } from './gmessages';
import { gUtf8Casefold } from './guniprop';
import { gUtf8Collate } from './gunicollate';
import type { ProgramLookup } from './gutils';
import { xfceExpandDesktopEntryFieldCodes } from './xfce-miscutils';
import { XfceRcSimple } from '../../libxfce4ui/xfce-rc';
import { xfceSpawnCommandLine, type SpawnProcess } from './xfce-spawn';

export const TEXT_WIDTH = 128;
export const ICON_WIDTH = 48;
export const SETTINGS_MENU = 'menus/xfce-settings-manager.menu';
export const MENUFILE = '/etc/xdg/' + SETTINGS_MENU;
// gtk_image_new_from_icon_name (..., GTK_ICON_SIZE_BUTTON) in dialog_init
export const BUTTON_ICONS = ['help-browser', 'go-previous-symbolic', 'window-close-symbolic'] as const;
export const BUTTON_ICON_SIZE = 16;

type Services = Pick<PlatformServices, 'xfconf' | 'garcon' | 'icons' | 'launcher' | 'fs' | 'env'>;
export type DialogItem = {
	id: string; name: string; iconUrl: string; tooltip: string; filterText: string;
};
export type DialogCategory = { id: string; name: string; items: DialogItem[] };
/** Which items of each category pass the filter, and whether its box is visible. */
export type CategoryFilter = { id: string; visible: boolean; items: string[] };
type Row = { item: DialogItem; entry: DesktopEntry; directory: string };
export type WindowSize = { width: number; height: number; maximized: boolean; fullscreen: boolean };
type Send = (type: string, payload?: CloneValue) => void;

/** The manager process: environ (after g_setenv), working directory, logging. */
export interface ManagerProcess {
	env: Readonly<Record<string, string>>;
	cwd: string;
	log(level: GLogLevel, domain: string, message: string): void;
	/** g_get_prgname (); the manager never calls g_set_application_name. */
	prgname?: string;
}

/** A libxfce4ui dialog for the view, with the icon URLs it shows. */
export type XfceDialogMessage = { id: number; spec: XfceMessageDialogSpec; question: boolean; icons: Record<string, string> };

// GTK_ICON_SIZE_DIALOG and GTK_ICON_SIZE_BUTTON, the sizes
// xfce_message_dialog_new uses for its image and mixed buttons
const DIALOG_ICON_SIZE = 48;

// libxfce4ui xfce-spawn.c: the g_once message both spawn paths share
const STARTUP_NOTICE = 'startup notification not supported for wayland sessions';

// xfconf-gvaluefuncs.c xfconf_gvariant_to_gvalue: GType names of the D-Bus
// types xfconf_channel_get_int can meet.
const gtypeNames: Record<string, string> = {
	i: 'gint', n: 'gint', u: 'guint', q: 'guint', x: 'gint64', t: 'guint64', b: 'gboolean',
	y: 'guchar', s: 'gchararray', d: 'gdouble', av: 'GPtrArray', as: 'GStrv',
};

// dialog.c entry_changed and menu_reload: g_utf8_casefold (g_utf8_normalize
// (text, -1, G_NORMALIZE_DEFAULT)); G_NORMALIZE_DEFAULT is NFD.
export function filterNormalize(text: string): string {
	return gUtf8Casefold(text.normalize('NFD'));
}

export class XfceSettingsManagerDialog {
	private readonly channel;
	private categories: DialogCategory[] = [];
	private visibility = new Map<string, boolean>();
	private store: Row[] = [];
	private filterText: string | null = null;
	private subscriptions: Unsubscribe[] = [];
	private reloadGeneration = 0;
	private disposed = false;
	private menuPath = MENUFILE;
	private iconReleases: string[] = [];
	private helpPage: string | null = null;
	private helpComponent: string | null = null;
	private helpVersion: string | null = null;
	private readonly process: ManagerProcess;
	private readonly spawnProcess: SpawnProcess;
	private readonly lookup: ProgramLookup;
	private readonly helpHost: HelpHost;
	private readonly dialogs = new Map<number, { resolve(response: number): void; toggled?(active: boolean): void }>();
	private nextDialog = 1;
	/** The running help flow and error dialog, for tests and shutdown. */
	helpTask?: Promise<void>;
	errorTask?: Promise<void>;
	width = 640;
	height = 500;

	constructor(private readonly services: Services, private readonly send: Send, process?: ManagerProcess) {
		this.process = process ?? { env: services.env, cwd: services.env.HOME || '/', log() {} };
		this.lookup = { fs: services.fs, env: this.process.env, cwd: this.process.cwd };
		this.spawnProcess = {
			launcher: services.launcher, lookup: this.lookup,
			message: text => this.process.log('message', 'libxfce4ui', text),
		};
		this.helpHost = this.createHelpHost();
		this.channel = services.xfconf.channel('xfce4-settings-manager');
	}

	// libxfce4ui's HelpHost on this process: its environ, files, launcher
	// (the kernel parents its children to this process) and view.
	private createHelpHost(): HelpHost {
		const { fs, launcher } = this.services;
		const encoder = new TextEncoder(), decoder = new TextDecoder();
		return {
			env: this.process.env,
			cwd: this.process.cwd,
			isExecutable: async path => {
				try { const info = await fs.stat(path); return !info.directory && info.executable === true; } catch { return false; }
			},
			spawn: async (argv, env) => { await launcher.spawn(argv, { cwd: this.process.cwd, env }); },
			showUri: uri => launcher.openUri(uri),
			question: (spec, toggled) => this.runDialog(spec, true, toggled),
			message: spec => this.runDialog(spec, false),
			readFile: async path => {
				try {
					if ((await fs.stat(path)).directory) return undefined;
					return decoder.decode(await fs.readFile(path));
				} catch { return undefined; }
			},
			writeFileAtomic: (path, text) => fs.writeFileAtomic(path, encoder.encode(text)),
			mkdir: path => fs.mkdir(path, true),
			log: (level, domain, text) => {
				// g_once: one notice per process, whichever spawn comes first
				if (text === STARTUP_NOTICE) {
					if (this.spawnProcess.startupNotifyWarned) return;
					this.spawnProcess.startupNotifyWarned = true;
				}
				this.process.log(level, domain, text);
			},
		};
	}

	// Sends a libxfce4ui dialog to the view and resolves with its response.
	private async runDialog(spec: XfceMessageDialogSpec, question: boolean, toggled?: (active: boolean) => void): Promise<number> {
		const icons: Record<string, string> = {};
		const want: [string, number][] = [];
		if (spec.icon) want.push([spec.icon, DIALOG_ICON_SIZE]);
		for (const button of spec.buttons) if (button.type === 'mixed' && button.icon) want.push([button.icon, BUTTON_ICON_SIZE]);
		const resolved = await Promise.all(want.map(async ([name, size]) => {
			const icon = await this.services.icons.lookup(name, size, 1, { gicon: true }).catch(() => undefined);
			return icon ? [name + '@' + size, icon.url] as const : undefined;
		}));
		for (const entry of resolved) if (entry) icons[entry[0]] = entry[1];
		const id = this.nextDialog++;
		return new Promise(resolve => {
			this.dialogs.set(id, { resolve, toggled });
			const message: XfceDialogMessage = { id, spec, question, icons };
			this.send('xfce-dialog', message as unknown as CloneValue);
		});
	}

	/** The view's answer to an xfce-dialog message. */
	dialogResponse(id: number, response: number): void {
		const dialog = this.dialogs.get(id);
		if (!dialog) return;
		this.dialogs.delete(id);
		dialog.resolve(response);
	}

	/** A toggle of the question dialog's check button. */
	dialogToggled(id: number, active: boolean): void {
		this.dialogs.get(id)?.toggled?.(active);
	}

	// xfconf-channel.c xfconf_channel_get_int: the value is used only when
	// xfconfd stores it as an int; read errors fall back silently (the
	// ERROR_CHECK warning is compiled out of release builds).
	private async getInt(property: string, fallback: number): Promise<number> {
		let variant;
		try { variant = await this.channel.getPropertyVariant(property); } catch { return fallback; }
		if (!variant) return fallback;
		if (variant.signature === 'i' || variant.signature === 'n') return Number(variant.value);
		this.process.log('warning', 'xfconf', 'Type gint does not match type ' + (gtypeNames[variant.signature] ?? variant.signature) + ' of property ' + property);
		return fallback;
	}

	// C 180-286: xfce_settings_manager_dialog_init, worker operations.
	async init(): Promise<void> {
		const env = this.process.env;
		const home = env.XDG_CONFIG_HOME || (env.HOME ? env.HOME + '/.config' : '');
		const roots = [home, ...(env.XDG_CONFIG_DIRS || '/etc/xdg').split(':')].filter(root => root.startsWith('/'));
		const [menuCandidates, width, height] = await Promise.all([
			Promise.all(roots.map(async root => {
				const path = root.replace(/\/$/, '') + '/' + SETTINGS_MENU;
				try { return !(await this.services.fs.stat(path)).directory ? path : undefined; }
				catch { return undefined; }
			})),
			this.getInt('/last/window-width', 640),
			this.getInt('/last/window-height', 500),
		]);
		const foundMenu = menuCandidates.find(Boolean);
		if (foundMenu) this.menuPath = foundMenu;
		this.width = width;
		this.height = height;
		await this.menuReload();
		this.subscriptions.push(this.services.garcon.subscribe(() => { void this.menuReload(); }));
		// GIcon cells follow the icon theme; the worker resolves URLs, so a
		// theme change reloads them.
		this.subscriptions.push(this.services.icons.subscribe(() => { void this.menuReload(); }));
	}

	/** Button image URLs for the view (dialog_init gtk_button_set_image). */
	async buttonIcons(): Promise<Record<string, string>> {
		const entries = await Promise.all(BUTTON_ICONS.map(async name => {
			const icon = await this.services.icons.lookup(name, BUTTON_ICON_SIZE, 1, { gicon: true }).catch(() => undefined);
			return icon ? [name, icon.url] as const : undefined;
		}));
		const icons: Record<string, string> = {};
		for (const entry of entries) if (entry) icons[entry[0]] = entry[1];
		return icons;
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

	// C 357-400. Returns true when the dialog is destroyed (gtk_main_quit).
	async response(responseId: number, size?: WindowSize): Promise<boolean> {
		if (responseId === -1) return false; // GTK_RESPONSE_NONE
		if (responseId === -11) { // GTK_RESPONSE_HELP
			// g_get_application_name falls back to the prgname, which gives
			// the generic question text; the dialog is the transient parent
			const prgname = this.process.prgname ?? 'xfce4-settings-manager';
			const request: HelpRequest = {
				component: this.helpComponent ?? 'xfce4-settings', applicationName: prgname, prgname, parent: true,
				...(this.helpPage !== null ? { page: this.helpPage } : {}),
				...(this.helpVersion !== null ? { version: this.helpVersion } : {}),
			};
			// xfce_dialog_show_help_with_version returns at once; the answer
			// arrives as a later view message, so the caller must not wait
			this.helpTask = showHelpWithVersion(this.helpHost, request).catch(error => {
				this.process.log('critical', 'libxfce4ui', error instanceof Error ? error.message : String(error));
			});
			return false;
		}
		// the window state and size come from the WM at close; without
		// them (gdk_window_get_state unknown) nothing is written
		if (size && !size.maximized && !size.fullscreen) {
			await this.channel.setProperty('/last/window-width', Math.trunc(size.width), 'i');
			await this.channel.setProperty('/last/window-height', Math.trunc(size.height), 'i');
		}
		return true;
	}

	// C 651-704.
	entryChanged(text: string): void {
		const filterText = text === '' ? null : filterNormalize(text);
		if (this.filterText !== filterText) {
			this.filterText = filterText;
			for (const category of this.categories) this.visibility.set(category.id, this.filteredItems(category).length > 0);
			this.publishFilter();
		} else {
			// upstream frees and clears filter_text here without refiltering,
			// so a later reload shows every item while the entry has text
			this.filterText = null;
		}
	}

	// C 708-776, Return branch; Escape stays in the view. The view sends
	// only GDK_KEY_Return, never KP_Enter.
	async entryKeyPress(key: string): Promise<boolean> {
		if (key !== 'Return') return false;
		let nVisibleItems = 0;
		for (const category of this.categories) {
			if (!this.visibility.get(category.id)) continue;
			nVisibleItems += this.filteredItems(category).length;
			if (nVisibleItems > 1) break;
		}
		for (const category of this.categories) {
			if (!this.visibility.get(category.id)) continue;
			const first = this.filteredItems(category)[0];
			if (nVisibleItems === 1) {
				if (first) await this.itemActivated(first.id);
			} else this.send('cursor-first', category.id);
			break;
		}
		return true;
	}

	// C 820-922, non-X11 branch.
	async spawn(entry: DesktopEntry): Promise<void> {
		const command = await xfceExpandDesktopEntryFieldCodes(entry.exec, null, entry.icon, entry.name, gFilenameToUri(entry.path), false);
		// read the keys garcon does not parse; xfce_rc_simple_open returns
		// NULL for a missing or unreadable file
		try {
			if (!(await this.services.fs.stat(entry.path)).directory) {
				// xfce_rc_simple_open (path, TRUE); no group is set, so the
				// reads use the last [section] of the file
				const rc = new XfceRcSimple(entry.path, true, this.process.env);
				rc.parse(new TextDecoder().decode(await this.services.fs.readFile(entry.path)));
				if (rc.readBoolEntry('X-XfcePluggable', false)) {
					this.helpPage = rc.readEntry('X-XfceHelpPage', true) ?? null;
					this.helpComponent = rc.readEntry('X-XfceHelpComponent', true) ?? null;
					this.helpVersion = rc.readEntry('X-XfceHelpVersion', true) ?? null;
				}
			}
		} catch { /* no rc */ }
		if (command === null) return;
		try {
			await xfceSpawnCommandLine(this.spawnProcess, command, entry.startupNotify === true);
		} catch (error) {
			// xfce_dialog_show_error runs a modal dialog; its answer comes as a
			// later view message, so the activation does not wait for it
			this.errorTask = this.helpHost.message(errorDialogSpec('Unable to start "' + command + '"', error instanceof Error ? error.message : String(error))).then(() => {});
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
	async menuCollect(menu: MenuTree, items: DesktopEntry[]): Promise<void> {
		const itemNodes = menu.children.filter((n): n is Extract<MenuTree['children'][number], { kind: 'item' }> => n.kind === 'item');
		const vis = await Promise.all(itemNodes.map(n => garconMenuItemGetElementVisible(this.lookup, n.entry)));
		for (let i = 0; i < itemNodes.length; i++) if (vis[i]) items.unshift(itemNodes[i].entry);
		for (const node of menu.children) if (node.kind === 'menu') await this.menuCollect(node, items);
	}

	// C 1182-1188.
	menuSort(a: DesktopEntry, b: DesktopEntry): number {
		return gUtf8Collate(a.name, b.name);
	}

	// C 1192-1311.
	async menuReload(): Promise<void> {
		const generation = ++this.reloadGeneration;
		const releases: string[] = [];
		try {
			const menu = await this.services.garcon.load(this.menuPath);
			const categories: DialogCategory[] = [];
			const store: Row[] = [];
			const submenus = menu.children.filter((el): el is Extract<MenuTree['children'][number], { kind: 'menu' }> => el.kind === 'menu' && el.directory !== null);
			const collected = await Promise.all(submenus.map(async element => {
				const items: DesktopEntry[] = [];
				await this.menuCollect(element, items);
				items.sort((a, b) => this.menuSort(a, b));
				return { element, items };
			}));
			const iconEntries = collected.flatMap(({ items }) => items);
			const iconUrls = new Map<DesktopEntry, string>();
			await Promise.all(iconEntries.map(async entry => {
				if (!entry.icon) return;
				const icon = await this.services.icons.lookup(entry.icon, ICON_WIDTH, 1, { gicon: true }).catch(() => undefined);
				if (icon) { iconUrls.set(entry, icon.url); return; }
				if (entry.icon.startsWith('/')) {
					const file = await this.services.fs.openUrl(entry.icon).catch(() => undefined);
					if (file) { iconUrls.set(entry, file.url); releases.push(file.releaseId); }
				}
			}));
			for (const { element, items } of collected) {
				if (!items.length) continue;
				const category: DialogCategory = { id: element.id, name: element.name, items: [] };
				for (const entry of items) {
					const filterText = filterNormalize(entry.name + '\n' + (entry.comment ?? '(null)') + '\n' + entry.keywords.join(''));
					const item: DialogItem = { id: entry.id, name: entry.name, tooltip: entry.comment ?? '', iconUrl: iconUrls.get(entry) ?? '', filterText };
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
			// add_category shows every new box, even one the active filter
			// leaves empty; only the next entry change hides it
			this.visibility = new Map(categories.map(category => [category.id, true]));
			this.publish();
		} catch (error) {
			if (!this.disposed && generation === this.reloadGeneration) {
				this.process.log('critical', 'xfce4-settings-manager', 'Failed to load menu: ' + (error instanceof Error ? error.message : String(error)));
				this.store = [];
				this.categories = [];
				this.visibility.clear();
				this.publish();
			}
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

	private filteredItems(category: DialogCategory): DialogItem[] {
		return this.store.filter(row => this.filterCategory(row, category)).map(row => row.item);
	}

	/** Categories with a visible box and the items their filter model shows. */
	visibleCategories(): DialogCategory[] {
		return this.categories.filter(category => this.visibility.get(category.id))
			.map(category => ({ id: category.id, name: category.name, items: this.filteredItems(category) }));
	}

	filterState(): CategoryFilter[] {
		return this.categories.map(category => ({
			id: category.id, visible: this.visibility.get(category.id) === true,
			items: this.filteredItems(category).map(item => item.id),
		}));
	}

	/** Full rebuild after menu_reload: every category with all its items. */
	publish(): void {
		if (this.disposed) return;
		this.send('categories', this.categories);
		this.send('filter', this.filterState());
	}

	/** gtk_tree_model_filter_refilter and box visibility, keeping the widgets. */
	private publishFilter(): void {
		if (!this.disposed) this.send('filter', this.filterState());
	}
}
