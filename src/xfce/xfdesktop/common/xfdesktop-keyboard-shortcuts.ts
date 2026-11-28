// xfdesktop common/xfdesktop-keyboard-shortcuts.c, 37729c47 with
// wasm/xfce/patches/xfdesktop-37729c47-accel-map-save.patch.
// SPDX-License-Identifier: GPL-2.0-or-later
// The action tables and getters. Loading, watching and saving accels.scm
// (xfdesktop_keyboard_shortcuts_init/save/shutdown and their helpers) are
// translated by the common owner; see PORT_STATUS.md.
import {
	XfceGtkMenuItemType, xfceGtkAccelMapAddEntries, xfceGtkTranslateActionEntries,
	type GtkAccelClosure, type XfceGtkActionEntry,
} from './gtk-accel.ts';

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

// dummy_callback: replaced by every fixup before use.
const dummyCallback: GtkAccelClosure = () => {
	throw Error('xfdesktop action entry has no callback');
};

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
