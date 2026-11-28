// xfdesktop common/xfdesktop-keyboard-shortcuts.c, 37729c47 with
// wasm/xfce/patches/xfdesktop-37729c47-accel-map-save.patch.
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker side: the action tables and getters, and accels.scm under
// $XDG_CONFIG_HOME/xfce4/desktop/ (load, watch, delayed save). The C file
// keeps its state in statics, so these functions share module state; the
// file operations go through the PlatformServices handed to init. GLib on
// wasm32 has no local file monitor, so the wasm xfdesktop never reloads a
// changed accels.scm; this port watches it as upstream does elsewhere.
import {
	GtkAccelMap, XfceGtkMenuItemType, gtkAccelMapForeach, gtkAccelMapLoad, gtkAcceleratorName, gStrescape,
	xfceGtkAccelMapAddEntries, xfceGtkTranslateActionEntries, type GtkAccelClosure, type XfceGtkActionEntry,
} from './gtk-accel.ts';
import { GFileMonitor, GFileMonitorEvent } from './g-file-monitor.ts';
import { XfceResourceType, xfceResourceLookup, xfceResourceSaveLocation } from './xfce-resource.ts';
import type { FileSystem } from '../../../vgtk/platform/index.ts';

const ACCEL_MAP_REL_DIR = 'xfce4/desktop/';
const ACCEL_MAP_REL_FILE = ACCEL_MAP_REL_DIR + 'accels.scm';

const DUMMY_ACCEL_PATH = '<Actions>/Xfdesktop/dummy';

// vibeOS: how long the accel map has to stay unchanged before it is saved
const ACCEL_MAP_SAVE_DELAY_MS = 1000;

/** The PlatformServices parts accels.scm needs, and g_get_prgname (). */
export interface KeyboardShortcutsServices {
	env: Readonly<Record<string, string>>;
	fs: Pick<FileSystem, 'stat' | 'mkdir' | 'readFile' | 'writeFile' | 'readDir' | 'watch'>;
	prgname?: string | null;
}

export type ShortcutActionFixupFunc = (entry: XfceGtkActionEntry) => void;

export const enum XfceDesktopActions {
	Reload,
	ReloadAlt1,
	ReloadAlt2,
	PopupPrimaryMenu,
	PopupPrimaryMenuAlt1,
	PopupSecondaryMenu,
	PopupSecondaryMenuAlt1,
	NextBackground,
}

export const enum XfdesktopIconViewActions {
	Activate,
	ActivateAlt1,
	ActivateAlt2,
	ActivateAlt3,
	ActivateAlt4,
	ToggleCursor,
	ToggleCursorAlt1,
	SelectAll,
	UnselectAll,
	ArrangeIcons,
}

export const enum XfdesktopWindowIconManagerActions {
	Unminimize,
	Close,
}

export const enum XfdesktopFileIconManagerActions {
	CreateFolder,
	CreateDocument,
	Open,
	OpenWithOther,
	OpenFilesystem,
	OpenHome,
	OpenTrash,
	Rename,
	Cut,
	CutAlt1,
	Copy,
	CopyAlt1,
	Paste,
	PasteAlt1,
	PasteIntoFolder,
	Trash,
	TrashAlt1,
	TrashAlt2,
	EmptyTrash,
	Delete,
	DeleteAlt1,
	DeleteAlt2,
	ToggleShowHidden,
	Properties,
	PropertiesAlt1,
	PropertiesAlt2,
}

// xfdesktop-keyboard-shortcuts.c dummy_callback: every fixup replaces it
// before use (g_assert_not_reached).
const dummyCallback: GtkAccelClosure = () => {
	throw Error('xfdesktop action entry has no callback');
};

let accelMapFileMonitor: GFileMonitor | null = null;
let accelMapDirMonitor: GFileMonitor | null = null;
let accelMapSaveId: ReturnType<typeof setTimeout> | 0 = 0;
let accelMapChangedId = 0;
let shortcutServices: KeyboardShortcutsServices | null = null;

function servicesOf(services?: KeyboardShortcutsServices): KeyboardShortcutsServices {
	const result = services ?? shortcutServices;
	if (!result) throw Error('xfdesktop keyboard shortcuts are not initialized');
	return result;
}

// vibeOS: connecting the action entries at startup changes the accel map
// once per entry, and upstream saved the whole map on every change. A
// burst of changes is saved once, when it ends.
// xfdesktop-keyboard-shortcuts.c accel_map_save_timeout
function accelMapSaveTimeout(): void {
	accelMapSaveId = 0;
	void xfdesktopKeyboardShortcutsSave().catch(error => console.warn(String(error)));
}

// xfdesktop-keyboard-shortcuts.c accel_map_changed
function accelMapChanged(_accelMap: GtkAccelMap, accelPath: string): void {
	if (accelPath !== DUMMY_ACCEL_PATH) {
		if (accelMapSaveId !== 0) clearTimeout(accelMapSaveId);
		accelMapSaveId = setTimeout(accelMapSaveTimeout, ACCEL_MAP_SAVE_DELAY_MS);
	}
}

// vibeOS: gtk_accel_map_save_fd () with one write () for the whole file
// instead of one per entry. Same header and lines (accel_map_print () in
// gtk/gtkaccelmap.c of GTK 3.24.53).
// xfdesktop-keyboard-shortcuts.c accel_map_append_entry
function accelMapAppendEntry(text: string[], accelPath: string, accelKey: number, accelMods: number, changed: boolean): void {
	if (!changed) text.push('; ');
	text.push('(gtk_accel_path "');
	text.push(gStrescape(accelPath));
	text.push('" "');
	text.push(gStrescape(gtkAcceleratorName(accelKey, accelMods)));
	text.push('")\n');
}

/** The bytes accel_map_save_file writes. */
export function accelMapSaveText(prgname: string | null): string {
	const text = ['; '];
	if (prgname != null) text.push(prgname);
	text.push(' GtkAccelMap rc-file         -*- scheme -*-\n');
	text.push('; this file is an automated accelerator map dump\n');
	text.push(';\n');
	gtkAccelMapForeach((path, key, mods, changed) => accelMapAppendEntry(text, path, key, mods, changed));
	return text.join('');
}

// xfdesktop-keyboard-shortcuts.c accel_map_save_file. fs.writeFile opens,
// truncates and writes in one request; a failure there is the g_open
// failure upstream passes over in silence.
async function accelMapSaveFile(services: KeyboardShortcutsServices, filename: string): Promise<void> {
	const text = accelMapSaveText(services.prgname === undefined ? 'xfdesktop' : services.prgname);
	try {
		await services.fs.writeFile(filename, new TextEncoder().encode(text));
	} catch {
		// fd < 0
	}
}

// xfdesktop-keyboard-shortcuts.c find_accel_map_filename
function findAccelMapFilename(services: KeyboardShortcutsServices): Promise<string | null> {
	return xfceResourceLookup(services, XfceResourceType.Config, ACCEL_MAP_REL_FILE);
}

// xfdesktop-keyboard-shortcuts.c load_accel_map
async function loadAccelMap(services: KeyboardShortcutsServices): Promise<boolean> {
	const accelMapFilename = await findAccelMapFilename(services);
	if (accelMapFilename != null) {
		await gtkAccelMapLoad(services.fs, accelMapFilename);
		// g_signal_emit_by_name without a detail: only plain "changed"
		// handlers (the managers' reconnects) see it.
		GtkAccelMap.get().emit('changed', DUMMY_ACCEL_PATH, 0, 0);
		return true;
	}
	return false;
}

// xfdesktop-keyboard-shortcuts.c accel_map_dir_changed
async function accelMapDirChanged(services: KeyboardShortcutsServices, file: string, eventType: GFileMonitorEvent): Promise<void> {
	switch (eventType) {
		case GFileMonitorEvent.Created: {
			const accelMapFilename = await xfceResourceSaveLocation(services, XfceResourceType.Config, ACCEL_MAP_REL_FILE, true);
			if (accelMapFilename != null) {
				// g_file_equal on two local paths
				if (accelMapFilename === file) {
					unwatchAccelMapDirectory();
					await watchAccelMapFile(services);
					await loadAccelMap(services);
				}
			}
			break;
		}
		default:
			break;
	}
}

// xfdesktop-keyboard-shortcuts.c unwatch_accel_map_directory
function unwatchAccelMapDirectory(): boolean {
	if (accelMapDirMonitor != null) {
		accelMapDirMonitor.cancel();
		accelMapDirMonitor.dispose();
		accelMapDirMonitor = null;
		return true;
	}
	return false;
}

// xfdesktop-keyboard-shortcuts.c watch_accel_map_directory
async function watchAccelMapDirectory(services: KeyboardShortcutsServices): Promise<void> {
	unwatchAccelMapDirectory();
	const accelMapDirname = await xfceResourceSaveLocation(services, XfceResourceType.Config, ACCEL_MAP_REL_DIR, true);
	if (accelMapDirname != null) {
		const monitor = GFileMonitor.monitorDirectory(services.fs, accelMapDirname);
		accelMapDirMonitor = monitor;
		monitor.connect('changed', (_monitor, file: string, _other: string | null, eventType: GFileMonitorEvent) => {
			void accelMapDirChanged(services, file, eventType).catch(error => console.warn(String(error)));
		});
	}
}

// xfdesktop-keyboard-shortcuts.c accel_map_file_changed
async function accelMapFileChanged(services: KeyboardShortcutsServices, eventType: GFileMonitorEvent): Promise<void> {
	switch (eventType) {
		case GFileMonitorEvent.Changed:
		case GFileMonitorEvent.ChangesDoneHint:
			await loadAccelMap(services);
			break;
		case GFileMonitorEvent.Deleted:
			unwatchAccelMapFile();
			await watchAccelMapDirectory(services);
			break;
		default:
			break;
	}
}

// xfdesktop-keyboard-shortcuts.c unwatch_accel_map_file
function unwatchAccelMapFile(): boolean {
	if (accelMapFileMonitor != null) {
		accelMapFileMonitor.cancel();
		accelMapFileMonitor.dispose();
		accelMapFileMonitor = null;
		return true;
	}
	return false;
}

// xfdesktop-keyboard-shortcuts.c watch_accel_map_file
async function watchAccelMapFile(services: KeyboardShortcutsServices): Promise<void> {
	unwatchAccelMapFile();
	const accelMapFilename = await findAccelMapFilename(services);
	if (accelMapFilename != null) {
		const monitor = GFileMonitor.monitorFile(services.fs, accelMapFilename);
		accelMapFileMonitor = monitor;
		monitor.connect('changed', (_monitor, _file: string, _other: string | null, eventType: GFileMonitorEvent) => {
			void accelMapFileChanged(services, eventType).catch(error => console.warn(String(error)));
		});
	}
}

// xfdesktop-keyboard-shortcuts.c xfdesktop_keyboard_shortcuts_init
export async function xfdesktopKeyboardShortcutsInit(services: KeyboardShortcutsServices): Promise<void> {
	shortcutServices = services;
	if (await loadAccelMap(services)) await watchAccelMapFile(services);
	accelMapChangedId = GtkAccelMap.get().connect('changed', (map, path: string) => accelMapChanged(map as GtkAccelMap, path));
}

// xfdesktop-keyboard-shortcuts.c xfdesktop_keyboard_shortcuts_save
export async function xfdesktopKeyboardShortcutsSave(services?: KeyboardShortcutsServices): Promise<void> {
	const resolved = servicesOf(services);
	const accelMapFilename = await xfceResourceSaveLocation(resolved, XfceResourceType.Config, ACCEL_MAP_REL_FILE, true);
	if (accelMapFilename != null) {
		const wasWatchingFile = unwatchAccelMapFile();
		const wasWatchingDir = unwatchAccelMapDirectory();
		await accelMapSaveFile(resolved, accelMapFilename);
		if (wasWatchingFile) await watchAccelMapFile(resolved);
		if (wasWatchingDir) await watchAccelMapDirectory(resolved);
	}
}

// xfdesktop-keyboard-shortcuts.c xfdesktop_keyboard_shortcuts_shutdown
export async function xfdesktopKeyboardShortcutsShutdown(services?: KeyboardShortcutsServices): Promise<void> {
	const resolved = services ?? shortcutServices;
	GtkAccelMap.get().disconnect(accelMapChangedId);
	accelMapChangedId = 0;
	// a change still waiting for its save is saved now
	if (accelMapSaveId !== 0) {
		clearTimeout(accelMapSaveId);
		accelMapSaveId = 0;
		if (resolved) await xfdesktopKeyboardShortcutsSave(resolved);
	}
	unwatchAccelMapFile();
	unwatchAccelMapDirectory();
}

function entry(id: number, path: string, accel: string, label: string | null): XfceGtkActionEntry {
	return {
		id, accelPath: path, defaultAccelerator: accel, menuItemType: XfceGtkMenuItemType.MenuItem,
		menuItemLabelText: label, menuItemTooltipText: null, menuItemIconName: null, callback: dummyCallback,
	};
}

const desktopEntries: XfceGtkActionEntry[] = [
	entry(XfceDesktopActions.Reload, '<Actions>/XfceDesktop/reload', '<Primary>r', '_Reload'),
	entry(XfceDesktopActions.ReloadAlt1, '<Actions>/XfceDesktop/reload-1', 'F5', null),
	entry(XfceDesktopActions.ReloadAlt2, '<Actions>/XfceDesktop/reload-2', 'Reload', null),
	entry(XfceDesktopActions.PopupPrimaryMenu, '<Actions>/XfceDesktop/primary-menu', '<Shift>F10', 'Activate _Primary Menu'),
	entry(XfceDesktopActions.PopupPrimaryMenuAlt1, '<Actions>/XfceDesktop/primary-menu-2', 'Menu', null),
	entry(XfceDesktopActions.PopupSecondaryMenu, '<Actions>/XfceDesktop/secondary-menu', '<Primary><Shift>F10', 'Activate _Secondary Menu'),
	entry(XfceDesktopActions.PopupSecondaryMenuAlt1, '<Actions>/XfceDesktop/secondary-menu-2', '<Primary>Menu', null),
	entry(XfceDesktopActions.NextBackground, '<Actions>/XfceDesktop/next-background', '', 'Cycle Next Background'),
];

const iconViewEntries: XfceGtkActionEntry[] = [
	entry(XfdesktopIconViewActions.Activate, '<Actions>/XfdesktopIconView/activate', 'space', '_Activate Icon'),
	entry(XfdesktopIconViewActions.ActivateAlt1, '<Actions>/XfdesktopIconView/activate-2', 'KP_Space', null),
	entry(XfdesktopIconViewActions.ActivateAlt2, '<Actions>/XfdesktopIconView/activate-3', 'Return', null),
	entry(XfdesktopIconViewActions.ActivateAlt3, '<Actions>/XfdesktopIconView/activate-4', 'ISO_Enter', null),
	entry(XfdesktopIconViewActions.ActivateAlt4, '<Actions>/XfdesktopIconView/activate-5', 'KP_Enter', null),
	entry(XfdesktopIconViewActions.ToggleCursor, '<Actions>/XfdesktopIconView/toggle-cursor', '<Primary>space', '_Toggle Cursor Icon'),
	entry(XfdesktopIconViewActions.ToggleCursorAlt1, '<Actions>/XfdesktopIconView/toggle-cursor-2', '<Primary>KP_Space', null),
	entry(XfdesktopIconViewActions.SelectAll, '<Actions>/XfdesktopIconView/select-all', '<Primary>a', 'Select _All'),
	entry(XfdesktopIconViewActions.UnselectAll, '<Actions>/XfdesktopIconView/unselect-all', 'Escape', 'U_nselect All'),
	entry(XfdesktopIconViewActions.ArrangeIcons, '<Actions>/XfdesktopIconView/arrange-icons', '', 'A_rrange Icons'),
];

const windowIconManagerEntries: XfceGtkActionEntry[] = [
	entry(XfdesktopWindowIconManagerActions.Unminimize, '<Actions>/XfdesktopWindowIconManager/unminimize', '<Primary>O', 'Un_minimize Window'),
	entry(XfdesktopWindowIconManagerActions.Close, '<Actions>/XfdesktopWindowIconManager/close', '<Primary>C', '_Close Window'),
];

const fileIconManagerEntries: XfceGtkActionEntry[] = [
	entry(XfdesktopFileIconManagerActions.CreateFolder, '<Actions>/XfdesktopFileIconManager/create-folder', '<Primary><Shift>n', 'Create _Folder'),
	entry(XfdesktopFileIconManagerActions.CreateDocument, '<Actions>/XfdesktopFileIconManager/create-document', '', 'Create _Document'),
	entry(XfdesktopFileIconManagerActions.Open, '<Actions>/XfdesktopFileIconManager/open', '<Primary>o', '_Open'),
	entry(XfdesktopFileIconManagerActions.OpenWithOther, '<Actions>/XfdesktopFileIconManager/open-with-other', '', 'Ope_n With Other Application'),
	entry(XfdesktopFileIconManagerActions.OpenFilesystem, '<Actions>/XfdesktopFileIconManager/open-filesystem', '', 'Open _Filesystem'),
	entry(XfdesktopFileIconManagerActions.OpenHome, '<Actions>/XfdesktopFileIconManager/open-home', '<Alt>Home', 'Open _Home'),
	entry(XfdesktopFileIconManagerActions.OpenTrash, '<Actions>/XfdesktopFileIconManager/open-trash', '', 'Open _Trash'),
	entry(XfdesktopFileIconManagerActions.Rename, '<Actions>/XfdesktopFileIconManager/rename', 'F2', '_Rename'),
	entry(XfdesktopFileIconManagerActions.Cut, '<Actions>/XfdesktopFileIconManager/cut', '<Primary>x', 'Cu_t'),
	entry(XfdesktopFileIconManagerActions.CutAlt1, '<Actions>/XfdesktopFileIconManager/cut-2', '', null),
	entry(XfdesktopFileIconManagerActions.Copy, '<Actions>/XfdesktopFileIconManager/copy', '<Primary>c', '_Copy'),
	entry(XfdesktopFileIconManagerActions.CopyAlt1, '<Actions>/XfdesktopFileIconManager/copy-2', '<Primary>Insert', null),
	entry(XfdesktopFileIconManagerActions.Paste, '<Actions>/XfdesktopFileIconManager/paste', '<Primary>v', '_Paste'),
	entry(XfdesktopFileIconManagerActions.PasteAlt1, '<Actions>/XfdesktopFileIconManager/paste-2', '<Shift>Insert', null),
	entry(XfdesktopFileIconManagerActions.PasteIntoFolder, '<Actions>/XfdesktopFileIconManager/paste-into-folder', '', 'Paste _Into Folder'),
	entry(XfdesktopFileIconManagerActions.Trash, '<Actions>/XfdesktopFileIconManager/trash', 'Delete', 'Mo_ve to Trash'),
	entry(XfdesktopFileIconManagerActions.TrashAlt1, '<Actions>/XfdesktopFileIconManager/trash-2', 'KP_Delete', null),
	entry(XfdesktopFileIconManagerActions.TrashAlt2, '<Actions>/XfdesktopFileIconManager/trash-3', '', null),
	entry(XfdesktopFileIconManagerActions.EmptyTrash, '<Actions>/XfdesktopFileIconManager/empty-trash', '', '_Empty Trash'),
	entry(XfdesktopFileIconManagerActions.Delete, '<Actions>/XfdesktopFileIconManager/delete', '<Shift>Delete', '_Delete'),
	entry(XfdesktopFileIconManagerActions.DeleteAlt1, '<Actions>/XfdesktopFileIconManager/delete-2', '<Shift>KP_Delete', null),
	entry(XfdesktopFileIconManagerActions.DeleteAlt2, '<Actions>/XfdesktopFileIconManager/delete-3', '', null),
	entry(XfdesktopFileIconManagerActions.ToggleShowHidden, '<Actions>/XfdesktopFileIconManager/toggle-show-hidden', '<Primary>h', 'Show _Hidden Files'),
	entry(XfdesktopFileIconManagerActions.Properties, '<Actions>/XfdesktopFileIconManager/properties', '<Alt>Return', '_Properties'),
	entry(XfdesktopFileIconManagerActions.PropertiesAlt1, '<Actions>/XfdesktopFileIconManager/properties-2', '<Alt>ISO_Enter', null),
	entry(XfdesktopFileIconManagerActions.PropertiesAlt2, '<Actions>/XfdesktopFileIconManager/properties-3', '<Alt>KP_Enter', null),
];

// DEFINE_ACTIONS_INIT_GETTER: fixup and accel map registration run once per
// table, on the first call, as g_once does; later callers get the same array.
function definedGetter(entries: XfceGtkActionEntry[]): (fixup: ShortcutActionFixupFunc | null) => XfceGtkActionEntry[] {
	let initialized = false;
	return fixup => {
		if (!initialized) {
			initialized = true;
			if (fixup) for (const item of entries) fixup(item);
			xfceGtkTranslateActionEntries(entries);
			xfceGtkAccelMapAddEntries(entries);
		}
		return entries;
	};
}

// xfdesktop_get_desktop_actions
export const getDesktopActions = definedGetter(desktopEntries);
// xfdesktop_get_icon_view_actions
export const getIconViewActions = definedGetter(iconViewEntries);
// xfdesktop_get_window_icon_manager_actions
export const getWindowIconManagerActions = definedGetter(windowIconManagerEntries);
// xfdesktop_get_file_icon_manager_actions
export const getFileIconManagerActions = definedGetter(fileIconManagerEntries);
