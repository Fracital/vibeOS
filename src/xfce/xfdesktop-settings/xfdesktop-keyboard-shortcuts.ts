// xfdesktop 4.21.1, common/xfdesktop-keyboard-shortcuts.c, 37729c47.
// Copyright (c) 2024 Brian Tarricone. SPDX-License-Identifier: GPL-2.0-or-later.
// With wasm/xfce/patches/xfdesktop-37729c47-accel-map-save.patch: changes
// are saved 1 s after the last one, and the file is written with one write.
export interface ShortcutEntry { id: string; path: string; defaultAccelerator: string; label: string | null }
export interface ShortcutSection { name: string; entries: ShortcutEntry[] }
export const sections: ShortcutSection[] = [
	{name: "Desktop", entries: [
		{"id": "XFCE_DESKTOP_ACTION_RELOAD", "path": "<Actions>/XfceDesktop/reload", "defaultAccelerator": "<Primary>r", "label": "_Reload"},
		{"id": "XFCE_DESKTOP_ACTION_RELOAD_ALT_1", "path": "<Actions>/XfceDesktop/reload-1", "defaultAccelerator": "F5", "label": null},
		{"id": "XFCE_DESKTOP_ACTION_RELOAD_ALT_2", "path": "<Actions>/XfceDesktop/reload-2", "defaultAccelerator": "Reload", "label": null},
		{"id": "XFCE_DESKTOP_ACTION_POPUP_PRIMARY_MENU", "path": "<Actions>/XfceDesktop/primary-menu", "defaultAccelerator": "<Shift>F10", "label": "Activate _Primary Menu"},
		{"id": "XFCE_DESKTOP_ACTION_POPUP_PRIMARY_MENU_ALT_1", "path": "<Actions>/XfceDesktop/primary-menu-2", "defaultAccelerator": "Menu", "label": null},
		{"id": "XFCE_DESKTOP_ACTION_POPUP_SECONDARY_MENU", "path": "<Actions>/XfceDesktop/secondary-menu", "defaultAccelerator": "<Primary><Shift>F10", "label": "Activate _Secondary Menu"},
		{"id": "XFCE_DESKTOP_ACTION_POPUP_SECONDARY_MENU_ALT_1", "path": "<Actions>/XfceDesktop/secondary-menu-2", "defaultAccelerator": "<Primary>Menu", "label": null},
		{"id": "XFCE_DESKTOP_ACTION_NEXT_BACKGROUND", "path": "<Actions>/XfceDesktop/next-background", "defaultAccelerator": "", "label": "Cycle Next Background"},
	]},
	{name: "Icons", entries: [
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_ACTIVATE", "path": "<Actions>/XfdesktopIconView/activate", "defaultAccelerator": "space", "label": "_Activate Icon"},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_ACTIVATE_ALT_1", "path": "<Actions>/XfdesktopIconView/activate-2", "defaultAccelerator": "KP_Space", "label": null},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_ACTIVATE_ALT_2", "path": "<Actions>/XfdesktopIconView/activate-3", "defaultAccelerator": "Return", "label": null},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_ACTIVATE_ALT_3", "path": "<Actions>/XfdesktopIconView/activate-4", "defaultAccelerator": "ISO_Enter", "label": null},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_ACTIVATE_ALT_4", "path": "<Actions>/XfdesktopIconView/activate-5", "defaultAccelerator": "KP_Enter", "label": null},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_TOGGLE_CURSOR", "path": "<Actions>/XfdesktopIconView/toggle-cursor", "defaultAccelerator": "<Primary>space", "label": "_Toggle Cursor Icon"},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_TOGGLE_CURSOR_ALT_1", "path": "<Actions>/XfdesktopIconView/toggle-cursor-2", "defaultAccelerator": "<Primary>KP_Space", "label": null},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_SELECT_ALL", "path": "<Actions>/XfdesktopIconView/select-all", "defaultAccelerator": "<Primary>a", "label": "Select _All"},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_UNSELECT_ALL", "path": "<Actions>/XfdesktopIconView/unselect-all", "defaultAccelerator": "Escape", "label": "U_nselect All"},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_ARRANGE_ICONS", "path": "<Actions>/XfdesktopIconView/arrange-icons", "defaultAccelerator": "", "label": "A_rrange Icons"},
	]},
	{name: "Window Icons", entries: [
		{"id": "XFDESKTOP_WINDOW_ICON_MANAGER_ACTION_UNMINIMIZE", "path": "<Actions>/XfdesktopWindowIconManager/unminimize", "defaultAccelerator": "<Primary>O", "label": "Un_minimize Window"},
		{"id": "XFDESKTOP_WINDOW_ICON_MANAGER_ACTION_CLOSE", "path": "<Actions>/XfdesktopWindowIconManager/close", "defaultAccelerator": "<Primary>C", "label": "_Close Window"},
	]},
	{name: "File Icons", entries: [
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_CREATE_FOLDER", "path": "<Actions>/XfdesktopFileIconManager/create-folder", "defaultAccelerator": "<Primary><Shift>n", "label": "Create _Folder"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_CREATE_DOCUMENT", "path": "<Actions>/XfdesktopFileIconManager/create-document", "defaultAccelerator": "", "label": "Create _Document"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_OPEN", "path": "<Actions>/XfdesktopFileIconManager/open", "defaultAccelerator": "<Primary>o", "label": "_Open"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_OPEN_WITH_OTHER", "path": "<Actions>/XfdesktopFileIconManager/open-with-other", "defaultAccelerator": "", "label": "Ope_n With Other Application"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_OPEN_FILESYSTEM", "path": "<Actions>/XfdesktopFileIconManager/open-filesystem", "defaultAccelerator": "", "label": "Open _Filesystem"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_OPEN_HOME", "path": "<Actions>/XfdesktopFileIconManager/open-home", "defaultAccelerator": "<Alt>Home", "label": "Open _Home"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_OPEN_TRASH", "path": "<Actions>/XfdesktopFileIconManager/open-trash", "defaultAccelerator": "", "label": "Open _Trash"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_RENAME", "path": "<Actions>/XfdesktopFileIconManager/rename", "defaultAccelerator": "F2", "label": "_Rename"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_CUT", "path": "<Actions>/XfdesktopFileIconManager/cut", "defaultAccelerator": "<Primary>x", "label": "Cu_t"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_CUT_ALT_1", "path": "<Actions>/XfdesktopFileIconManager/cut-2", "defaultAccelerator": "", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_COPY", "path": "<Actions>/XfdesktopFileIconManager/copy", "defaultAccelerator": "<Primary>c", "label": "_Copy"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_COPY_ALT_1", "path": "<Actions>/XfdesktopFileIconManager/copy-2", "defaultAccelerator": "<Primary>Insert", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_PASTE", "path": "<Actions>/XfdesktopFileIconManager/paste", "defaultAccelerator": "<Primary>v", "label": "_Paste"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_PASTE_ALT_1", "path": "<Actions>/XfdesktopFileIconManager/paste-2", "defaultAccelerator": "<Shift>Insert", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_PASTE_INTO_FOLDER", "path": "<Actions>/XfdesktopFileIconManager/paste-into-folder", "defaultAccelerator": "", "label": "Paste _Into Folder"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_TRASH", "path": "<Actions>/XfdesktopFileIconManager/trash", "defaultAccelerator": "Delete", "label": "Mo_ve to Trash"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_TRASH_ALT_1", "path": "<Actions>/XfdesktopFileIconManager/trash-2", "defaultAccelerator": "KP_Delete", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_TRASH_ALT_2", "path": "<Actions>/XfdesktopFileIconManager/trash-3", "defaultAccelerator": "", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_EMPTY_TRASH", "path": "<Actions>/XfdesktopFileIconManager/empty-trash", "defaultAccelerator": "", "label": "_Empty Trash"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_DELETE", "path": "<Actions>/XfdesktopFileIconManager/delete", "defaultAccelerator": "<Shift>Delete", "label": "_Delete"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_DELETE_ALT_1", "path": "<Actions>/XfdesktopFileIconManager/delete-2", "defaultAccelerator": "<Shift>KP_Delete", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_DELETE_ALT_2", "path": "<Actions>/XfdesktopFileIconManager/delete-3", "defaultAccelerator": "", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_TOGGLE_SHOW_HIDDEN", "path": "<Actions>/XfdesktopFileIconManager/toggle-show-hidden", "defaultAccelerator": "<Primary>h", "label": "Show _Hidden Files"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_PROPERTIES", "path": "<Actions>/XfdesktopFileIconManager/properties", "defaultAccelerator": "<Alt>Return", "label": "_Properties"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_PROPERTIES_ALT_1", "path": "<Actions>/XfdesktopFileIconManager/properties-2", "defaultAccelerator": "<Alt>ISO_Enter", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_PROPERTIES_ALT_2", "path": "<Actions>/XfdesktopFileIconManager/properties-3", "defaultAccelerator": "<Alt>KP_Enter", "label": null},
	]},
];

import type { FileSystem, Unsubscribe } from '../../vgtk/platform';
import { GtkAccelMap } from './gtk/gtkaccelmap';
import { gtkAcceleratorName as gtk_accelerator_name, gtkAcceleratorParse as gtk_accelerator_parse } from '../../vgtk/widgets/gtkAccelerator';
import { g_strescape, latin1ToBytes, utf8ToLatin1 } from './glib/gstrfuncs';

const ACCEL_MAP_REL_DIR = 'xfce4/desktop/';
const ACCEL_MAP_REL_FILE = ACCEL_MAP_REL_DIR + 'accels.scm';
const DUMMY_ACCEL_PATH = '<Actions>/Xfdesktop/dummy';
const ACCEL_MAP_SAVE_DELAY_MS = 1000;

const g_build_filename = (dir: string, rel: string) => dir.replace(/\/+$/, '') + '/' + rel.replace(/\/+$/, '');
const g_path_get_dirname = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';

// libxfce4util 4.21.0 libxfce4util/xfce-resource.c, XFCE_RESOURCE_CONFIG only.
export class XfceResourceConfig {
	readonly save: string;
	readonly list: string[];
	private readonly homes: string[];
	private inited?: Promise<void>;
	constructor(private readonly fs: FileSystem, env: Readonly<Record<string, string>>) {
		const home = env.HOME ?? '/';
		// _res_getenv: an empty variable is used as it is, only an unset one
		// falls back to the default.
		const getenv = (name: string, fallback: string) => env[name] ?? (fallback.startsWith('~') ? home + fallback.slice(1) : fallback);
		this.homes = ['XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME']
			.map((name, i) => getenv(name, ['~/.cache', '~/.local/share', '~/.config', '~/.local/state'][i]));
		this.save = this.homes[2];
		const list = [this.save];
		for (const dirs of [getenv('XDG_CONFIG_DIRS', '/etc/xdg'), '/etc/xdg']) {
			for (const dir of dirs.split(':')) if (dir.startsWith('/')) list.push(dir);
		}
		// _res_remove_duplicates, then _res_remove_trailing_slashes.
		this.list = [...new Set(list)].map(dir => dir.replace(/\/+$/, '') || '/');
	}

	// _res_init creates the four home directories on first use.
	private _res_init(): Promise<void> {
		this.inited ??= (async () => {
			for (const dir of this.homes) await this.xfce_mkdirhier(dir);
		})();
		return this.inited;
	}

	private async xfce_mkdirhier(dir: string): Promise<boolean> {
		try {
			await this.fs.mkdir(dir, true);
			return true;
		} catch {
			try { return (await this.fs.stat(dir)).directory; } catch { return false; }
		}
	}

	// xfce_resource_lookup: G_FILE_TEST_IS_REGULAR for a file name.
	async xfce_resource_lookup(filename: string): Promise<string | null> {
		await this._res_init();
		for (const dir of this.list) {
			const path = g_build_filename(dir, filename);
			try {
				const info = await this.fs.stat(path);
				if (!info.directory) return path;
			} catch { /* g_file_test fails on a missing path */ }
		}
		return null;
	}

	// xfce_resource_save_location
	async xfce_resource_save_location(relpath: string, create: boolean): Promise<string | null> {
		await this._res_init();
		const path = g_build_filename(this.save, relpath);
		const dir = relpath.endsWith('/') ? path : g_path_get_dirname(path);
		if (create && !(await this.xfce_mkdirhier(dir))) return null;
		return path;
	}
}

// The GFileMonitor events this file reacts to.
type MonitorEvent = 'changed' | 'changes-done-hint' | 'deleted' | 'created';

// common/xfdesktop-keyboard-shortcuts.c with
// wasm/xfce/patches/xfdesktop-37729c47-accel-map-save.patch. Every file
// operation runs on one queue: the C functions are synchronous, so a monitor
// event can never land between unwatching, writing and watching again.
export class XfdesktopKeyboardShortcuts {
	readonly accel_map = new GtkAccelMap();
	private accel_map_file_monitor: Unsubscribe | null = null;
	private accel_map_dir_monitor: Unsubscribe | null = null;
	private accel_map_save_id: ReturnType<typeof setTimeout> | null = null;
	private changed_handler = 0;
	private queue: Promise<void> = Promise.resolve();
	private dead = false;
	readonly resource: XfceResourceConfig;
	// Writes made, for tests: path and text.
	onWrite?: (path: string, text: string) => void;

	constructor(private readonly fs: FileSystem, env: Readonly<Record<string, string>>, private readonly prgname: string | null) {
		this.resource = new XfceResourceConfig(fs, env);
	}

	private enqueue(work: () => Promise<void>): Promise<void> {
		const next = this.queue.then(work);
		this.queue = next.catch(() => {});
		return next;
	}

	// accel_map_save_timeout
	private accel_map_save_timeout(): void {
		this.accel_map_save_id = null;
		void this.xfdesktop_keyboard_shortcuts_save();
	}

	// accel_map_changed
	private accel_map_changed(accel_path: string): void {
		if (accel_path !== DUMMY_ACCEL_PATH) {
			if (this.accel_map_save_id !== null) clearTimeout(this.accel_map_save_id);
			this.accel_map_save_id = setTimeout(() => this.accel_map_save_timeout(), ACCEL_MAP_SAVE_DELAY_MS);
		}
	}

	// accel_map_append_entry and the text half of accel_map_save_file,
	// built when the save is requested, as the C builds it.
	accel_map_text(): string {
		let text = '; ';
		if (this.prgname !== null) text += utf8ToLatin1(this.prgname);
		text += ' GtkAccelMap rc-file         -*- scheme -*-\n';
		text += '; this file is an automated accelerator map dump\n';
		text += ';\n';
		this.accel_map.gtk_accel_map_foreach((accel_path, accel_key, accel_mods, changed) => {
			if (!changed) text += '; ';
			text += '(gtk_accel_path "' + g_strescape(accel_path) + '" "' + g_strescape(gtk_accelerator_name(accel_key, accel_mods)) + '")\n';
		});
		return text;
	}

	// accel_map_save_file: g_open (O_CREAT | O_TRUNC | O_WRONLY) and one
	// write, so the file keeps its inode. A failed open is silent.
	private async accel_map_save_file(filename: string, text: string): Promise<void> {
		try {
			await this.fs.writeFile(filename, latin1ToBytes(text));
			this.onWrite?.(filename, text);
		} catch { /* fd < 0: nothing written, no warning */ }
	}

	// find_accel_map_filename
	private find_accel_map_filename(): Promise<string | null> {
		return this.resource.xfce_resource_lookup(ACCEL_MAP_REL_FILE);
	}

	// load_accel_map
	private async load_accel_map(): Promise<boolean> {
		const accel_map_filename = await this.find_accel_map_filename();
		if (accel_map_filename === null) return false;
		let text: string | undefined;
		try {
			const bytes = await this.fs.readFile(accel_map_filename);
			text = '';
			for (const byte of bytes) text += String.fromCharCode(byte);
		} catch { /* gtk_accel_map_load: g_open failed */ }
		if (text !== undefined) this.accel_map.gtk_accel_map_load_scanner(text);
		this.accel_map.emit_changed(DUMMY_ACCEL_PATH, 0, 0);
		return true;
	}

	// accel_map_dir_changed
	private async accel_map_dir_changed(event: MonitorEvent, file: string): Promise<void> {
		if (event !== 'created') return;
		const accel_map_filename = await this.resource.xfce_resource_save_location(ACCEL_MAP_REL_FILE, true);
		if (accel_map_filename !== null && accel_map_filename === file) {
			this.unwatch_accel_map_directory();
			await this.watch_accel_map_file();
			await this.load_accel_map();
		}
	}

	// unwatch_accel_map_directory
	private unwatch_accel_map_directory(): boolean {
		if (this.accel_map_dir_monitor === null) return false;
		this.accel_map_dir_monitor();
		this.accel_map_dir_monitor = null;
		return true;
	}

	// watch_accel_map_directory. The platform watch reports that something
	// in the directory changed; a CREATED event for the save path is a
	// transition of that path from missing to present.
	private async watch_accel_map_directory(): Promise<void> {
		this.unwatch_accel_map_directory();
		const accel_map_dirname = await this.resource.xfce_resource_save_location(ACCEL_MAP_REL_DIR, true);
		if (accel_map_dirname === null || this.dead) return;
		const target = g_build_filename(accel_map_dirname, 'accels.scm');
		const exists = async () => { try { await this.fs.stat(target); return true; } catch { return false; } };
		let present = await exists();
		let unsubscribe: Unsubscribe | null = null;
		unsubscribe = this.fs.watch(accel_map_dirname, () => void this.enqueue(async () => {
			if (this.accel_map_dir_monitor !== unsubscribe) return;
			const now = await exists();
			const created = now && !present;
			present = now;
			if (created) await this.accel_map_dir_changed('created', target);
		}));
		this.accel_map_dir_monitor = unsubscribe;
	}

	// accel_map_file_changed
	private async accel_map_file_changed(event: MonitorEvent): Promise<void> {
		switch (event) {
			case 'changed':
			case 'changes-done-hint':
				await this.load_accel_map();
				break;
			case 'deleted':
				this.unwatch_accel_map_file();
				await this.watch_accel_map_directory();
				break;
		}
	}

	// unwatch_accel_map_file
	private unwatch_accel_map_file(): boolean {
		if (this.accel_map_file_monitor === null) return false;
		this.accel_map_file_monitor();
		this.accel_map_file_monitor = null;
		return true;
	}

	// watch_accel_map_file: the monitor is on the file that was found, which
	// may be in XDG_CONFIG_DIRS rather than the save location.
	private async watch_accel_map_file(): Promise<void> {
		this.unwatch_accel_map_file();
		const accel_map_filename = await this.find_accel_map_filename();
		if (accel_map_filename === null || this.dead) return;
		let unsubscribe: Unsubscribe | null = null;
		unsubscribe = this.fs.watch(accel_map_filename, () => void this.enqueue(async () => {
			if (this.accel_map_file_monitor !== unsubscribe) return;
			let event: MonitorEvent = 'changed';
			try { await this.fs.stat(accel_map_filename); } catch { event = 'deleted'; }
			await this.accel_map_file_changed(event);
		}));
		this.accel_map_file_monitor = unsubscribe;
	}

	// xfdesktop_keyboard_shortcuts_init
	xfdesktop_keyboard_shortcuts_init(): Promise<void> {
		return this.enqueue(async () => {
			if (await this.load_accel_map()) await this.watch_accel_map_file();
			this.changed_handler = this.accel_map.connect_changed(path => this.accel_map_changed(path));
		});
	}

	// xfdesktop_keyboard_shortcuts_save: the map's text is taken when the
	// save is requested; the file operations follow on the queue.
	xfdesktop_keyboard_shortcuts_save(): Promise<void> {
		const text = this.accel_map_text();
		return this.enqueue(async () => {
			const accel_map_filename = await this.resource.xfce_resource_save_location(ACCEL_MAP_REL_FILE, true);
			if (accel_map_filename === null) return;
			const was_watching_file = this.unwatch_accel_map_file();
			const was_watching_dir = this.unwatch_accel_map_directory();
			await this.accel_map_save_file(accel_map_filename, text);
			if (was_watching_file) await this.watch_accel_map_file();
			if (was_watching_dir) await this.watch_accel_map_directory();
		});
	}

	// xfdesktop_keyboard_shortcuts_shutdown
	async xfdesktop_keyboard_shortcuts_shutdown(): Promise<void> {
		this.accel_map.disconnect(this.changed_handler);
		if (this.accel_map_save_id !== null) {
			clearTimeout(this.accel_map_save_id);
			this.accel_map_save_id = null;
			void this.xfdesktop_keyboard_shortcuts_save();
		}
		await this.enqueue(async () => {
			this.dead = true;
			this.unwatch_accel_map_file();
			this.unwatch_accel_map_directory();
		});
	}

	// The DEFINE_ACTIONS_INIT_GETTER getters for the four sections in the
	// order xfdesktop_keyboard_shortcut_settings_init calls them, each
	// running xfce_gtk_accel_map_add_entries (libxfce4ui
	// xfce-gtk-extensions.c) on its entries once.
	private actions_registered = false;
	xfdesktop_get_actions(): ShortcutSection[] {
		if (!this.actions_registered) {
			this.actions_registered = true;
			for (const section of sections) {
				for (const entry of section.entries) {
					const path = utf8ToLatin1(entry.path);
					if (path === '') continue;
					if (!this.accel_map.gtk_accel_map_lookup_entry(path)) {
						const {key, mods} = gtk_accelerator_parse(utf8ToLatin1(entry.defaultAccelerator));
						this.accel_map.gtk_accel_map_add_entry(path, key, mods);
					}
				}
			}
		}
		return sections;
	}
}
