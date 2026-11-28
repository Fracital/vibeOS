// GTK 3.24 gtk/gtkaccelmap.c, gtk/gtkaccelgroup.c and libxfce4ui
// libxfce4kbd-private/xfce-gtk-extensions.c, the subset xfdesktop uses.
// SPDX-License-Identifier: LGPL-2.1-or-later
// Worker side. The view forwards key presses it does not consume; the
// application activates them on the accel group, as GTK's toplevel key
// handling does before the focus widget sees them.
import { GObject } from '../../../vgtk/object.ts';

// GdkModifierType bits used by accelerators.
export const enum GdkModifierType {
	Shift = 1 << 0,
	Lock = 1 << 1,
	Control = 1 << 2,
	Mod1 = 1 << 3,
	Super = 1 << 26,
	Hyper = 1 << 27,
	Meta = 1 << 28,
}

export const GTK_DEFAULT_ACCEL_MOD_MASK = GdkModifierType.Shift | GdkModifierType.Control | GdkModifierType.Mod1
	| GdkModifierType.Super | GdkModifierType.Hyper | GdkModifierType.Meta;

export interface GtkAccelKey {
	/** X keysym name as gdk_keyval_name returns it ('space', 'F5', 'a'). 0 key is ''. */
	key: string;
	mods: number;
}

const modifierNames: [string, number][] = [
	['<primary>', GdkModifierType.Control], ['<control>', GdkModifierType.Control], ['<ctrl>', GdkModifierType.Control],
	['<ctl>', GdkModifierType.Control], ['<shift>', GdkModifierType.Shift], ['<shft>', GdkModifierType.Shift],
	['<alt>', GdkModifierType.Mod1], ['<mod1>', GdkModifierType.Mod1], ['<super>', GdkModifierType.Super],
	['<hyper>', GdkModifierType.Hyper], ['<meta>', GdkModifierType.Meta], ['<release>', 0],
];

// gtk_accelerator_parse, without keycodes. Single letters are lowered the
// way gdk_keyval_to_lower lowers Latin keysyms.
export function gtkAcceleratorParse(accelerator: string | null): GtkAccelKey {
	let rest = accelerator ?? '';
	let mods = 0;
	for (;;) {
		const match = /^<[^>]*>/.exec(rest);
		if (!match) break;
		const name = match[0].toLowerCase();
		const known = modifierNames.find(([candidate]) => candidate === name);
		if (!known) return { key: '', mods: 0 };
		mods |= known[1];
		rest = rest.slice(match[0].length);
	}
	if (!rest) return { key: '', mods: 0 };
	const key = rest.length === 1 ? rest.toLowerCase() : rest;
	return { key, mods };
}

// gtk_accelerator_name with the <Primary> spelling gtk_accel_map_save
// writes for Control.
export function gtkAcceleratorName(key: string, mods: number): string {
	let name = '';
	if (mods & GdkModifierType.Shift) name += '<Shift>';
	if (mods & GdkModifierType.Control) name += '<Primary>';
	if (mods & GdkModifierType.Mod1) name += '<Alt>';
	if (mods & GdkModifierType.Super) name += '<Super>';
	if (mods & GdkModifierType.Hyper) name += '<Hyper>';
	if (mods & GdkModifierType.Meta) name += '<Meta>';
	return name + key;
}

interface AccelMapEntry {
	path: string;
	key: GtkAccelKey;
	changed: boolean;
}

/** gtk_accel_map_get(): one map per worker, as one per GTK process. */
export class GtkAccelMap extends GObject {
	private static instance?: GtkAccelMap;
	private readonly entries = new Map<string, AccelMapEntry>();

	static get(): GtkAccelMap {
		GtkAccelMap.instance ??= new GtkAccelMap();
		return GtkAccelMap.instance;
	}

	/** Tests and dispose start from an empty map. */
	static reset(): void {
		GtkAccelMap.instance = undefined;
	}

	// gtk_accel_map_add_entry: the first registration wins.
	addEntry(path: string, key: string, mods: number): void {
		if (this.entries.has(path)) return;
		this.entries.set(path, { path, key: { key, mods: mods & GTK_DEFAULT_ACCEL_MOD_MASK }, changed: false });
	}

	// gtk_accel_map_lookup_entry
	lookupEntry(path: string): GtkAccelKey | null {
		const entry = this.entries.get(path);
		return entry ? { ...entry.key } : null;
	}

	// gtk_accel_map_change_entry, without conflict replacement, which
	// xfdesktop never requests outside the settings dialog.
	changeEntry(path: string, key: string, mods: number): boolean {
		const entry = this.entries.get(path);
		if (!entry) return false;
		const next = { key, mods: mods & GTK_DEFAULT_ACCEL_MOD_MASK };
		if (entry.key.key === next.key && entry.key.mods === next.mods) return true;
		entry.key = next;
		entry.changed = true;
		this.emit('changed::' + path, path, key, next.mods);
		return true;
	}

	// gtk_accel_map_foreach (changed entries) and foreach_unfiltered (all).
	foreach(callback: (path: string, key: string, mods: number, changed: boolean) => void, unfiltered = false): void {
		for (const entry of this.entries.values()) {
			if (unfiltered || entry.changed) callback(entry.path, entry.key.key, entry.key.mods, entry.changed);
		}
	}
}

export type GtkAccelClosure = (data: unknown) => void;

interface GroupEntry {
	path: string;
	closure: GtkAccelClosure;
	data: unknown;
}

/** gtk_accel_group_new. Closures are looked up through the map at activation. */
export class GtkAccelGroup extends GObject {
	private readonly closures: GroupEntry[] = [];

	// gtk_accel_group_connect_by_path
	connectByPath(path: string, closure: GtkAccelClosure, data: unknown): void {
		this.closures.push({ path, closure, data });
	}

	// gtk_accel_group_disconnect (GObject.disconnect takes a handler id)
	disconnectClosure(closure: GtkAccelClosure, data?: unknown): boolean {
		const index = this.closures.findIndex(entry => entry.closure === closure && (data === undefined || entry.data === data));
		if (index < 0) return false;
		this.closures.splice(index, 1);
		return true;
	}

	// gtk_accel_groups_activate for one group: the last connected closure
	// for a matching accelerator runs, as GTK walks newest first.
	activate(key: string, mods: number, map = GtkAccelMap.get()): boolean {
		const wanted = { key: key.length === 1 ? key.toLowerCase() : key, mods: mods & GTK_DEFAULT_ACCEL_MOD_MASK };
		for (let i = this.closures.length - 1; i >= 0; i--) {
			const entry = this.closures[i];
			const accel = map.lookupEntry(entry.path);
			if (accel && accel.key && accel.key === wanted.key && accel.mods === wanted.mods) {
				entry.closure(entry.data);
				return true;
			}
		}
		return false;
	}
}

export const enum XfceGtkMenuItemType {
	MenuItem,
	ImageMenuItem,
	CheckMenuItem,
	RadioMenuItem,
}

/** libxfce4ui XfceGtkActionEntry. */
export interface XfceGtkActionEntry {
	id: number;
	accelPath: string;
	defaultAccelerator: string;
	menuItemType: XfceGtkMenuItemType;
	menuItemLabelText: string | null;
	menuItemTooltipText: string | null;
	menuItemIconName: string | null;
	callback: GtkAccelClosure;
}

// xfce_gtk_translate_action_entries: the guest runs in C.UTF-8, so gettext
// returns the msgid.
export function xfceGtkTranslateActionEntries(_entries: XfceGtkActionEntry[]): void {}

// xfce_gtk_accel_map_add_entries
export function xfceGtkAccelMapAddEntries(entries: readonly XfceGtkActionEntry[], map = GtkAccelMap.get()): void {
	for (const entry of entries) {
		if (!entry.accelPath) continue;
		const key = gtkAcceleratorParse(entry.defaultAccelerator);
		map.addEntry(entry.accelPath, key.key, key.mods);
	}
}

// xfce_gtk_accel_group_connect_action_entries
export function xfceGtkAccelGroupConnectActionEntries(group: GtkAccelGroup, entries: readonly XfceGtkActionEntry[], data: unknown): void {
	for (const entry of entries) {
		if (entry.accelPath && entry.callback) group.connectByPath(entry.accelPath, entry.callback, data);
	}
}

// xfce_gtk_accel_group_disconnect_action_entries
export function xfceGtkAccelGroupDisconnectActionEntries(group: GtkAccelGroup, entries: readonly XfceGtkActionEntry[]): void {
	for (const entry of entries) {
		if (entry.callback) while (group.disconnectClosure(entry.callback)) { /* every connection of this closure */ }
	}
}

// xfce_gtk_get_action_entry_by_id
export function xfceGtkGetActionEntryById(entries: readonly XfceGtkActionEntry[], id: number): XfceGtkActionEntry | null {
	return entries.find(entry => entry.id === id) ?? null;
}
