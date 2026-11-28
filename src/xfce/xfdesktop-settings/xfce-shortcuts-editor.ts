// libxfce4ui 4.21.9, libxfce4kbd-private/xfce-shortcuts-editor.c.
// SPDX-License-Identifier: GPL-2.0-or-later.
// Worker half of the editor: the accel map checks and changes behind the
// shortcut, clear and reset buttons. xfdesktop passes no overlap groups,
// so shortcut_in_overlap_group is always FALSE.
import type { XfdesktopKeyboardShortcuts } from './xfdesktop-keyboard-shortcuts';
import { sections } from './xfdesktop-keyboard-shortcuts';
import { gtk_accelerator_name, gtk_accelerator_parse } from './gtk/gtkaccelgroup';
import { latin1ToUtf8, utf8ToLatin1 } from './glib/gstrfuncs';

// What the view does next. 'accepted' and 'changed' carry the new
// accelerator name for the button label (gtk_accelerator_get_label in the
// view); 'rejected' keeps the capture dialog prompting; 'in-use' shows the
// warning with the command name.
export type ShortcutEditResult =
	| { kind: 'accepted'; accelerator: string }
	| { kind: 'rejected' }
	| { kind: 'in-use'; command: string }
	| { kind: 'changed'; accelerator: string }
	| { kind: 'unchanged' };

interface ShortcutInfo { key: number; mods: number; current_path: string; in_use: boolean; other_path: string | null }

const entryFor = (path: string) => sections.flatMap(section => section.entries).find(entry => entry.path === path);

// xfce_shortcuts_editor_shortcut_check
function xfce_shortcuts_editor_shortcut_check(info: ShortcutInfo, path: string, key: number, mods: number): void {
	if (info.in_use) return;
	info.in_use = info.mods === mods && info.key === key && info.current_path !== path;
	if (info.in_use) info.other_path = path;
}

function find_in_use(model: XfdesktopKeyboardShortcuts, current_path: string, key: number, mods: number): ShortcutInfo {
	const info: ShortcutInfo = {key, mods, current_path, in_use: false, other_path: null};
	model.accel_map.gtk_accel_map_foreach_unfiltered((path, accel_key, accel_mods) => xfce_shortcuts_editor_shortcut_check(info, path, accel_key, accel_mods));
	return info;
}

// g_strrstr (other_path, "/") + 1, or the whole path without a slash.
const command_of = (other_path: string) => latin1ToUtf8(other_path.includes('/') ? other_path.slice(other_path.lastIndexOf('/') + 1) : other_path);

// xfce_shortcuts_editor_validate_shortcut; the accepted branch is what
// xfce_shortcuts_editor_shortcut_clicked then labels.
export function xfce_shortcuts_editor_validate_shortcut(model: XfdesktopKeyboardShortcuts, path: string, shortcut: string): ShortcutEditResult {
	const entry = entryFor(path);
	if (!entry) throw Error('Unknown accelerator path');
	if ([...shortcut].length === 0) return {kind: 'rejected'};
	const {key, mods} = gtk_accelerator_parse(utf8ToLatin1(shortcut));
	if (key === 0) return {kind: 'rejected'};
	const accel_path = utf8ToLatin1(entry.path);
	const info = find_in_use(model, accel_path, key, mods);
	if (info.in_use) return {kind: 'in-use', command: command_of(info.other_path!)};
	if (!model.accel_map.gtk_accel_map_change_entry(accel_path, key, mods, true)) return {kind: 'rejected'};
	return {kind: 'accepted', accelerator: latin1ToUtf8(gtk_accelerator_name(key, mods))};
}

// xfce_shortcuts_editor_shortcut_clear_clicked
export function xfce_shortcuts_editor_shortcut_clear_clicked(model: XfdesktopKeyboardShortcuts, path: string): ShortcutEditResult {
	const entry = entryFor(path);
	if (!entry) throw Error('Unknown accelerator path');
	return model.accel_map.gtk_accel_map_change_entry(utf8ToLatin1(entry.path), 0, 0, true) ? {kind: 'changed', accelerator: ''} : {kind: 'unchanged'};
}

// xfce_shortcuts_editor_shortcut_reset_clicked
export function xfce_shortcuts_editor_shortcut_reset_clicked(model: XfdesktopKeyboardShortcuts, path: string): ShortcutEditResult {
	const entry = entryFor(path);
	if (!entry) throw Error('Unknown accelerator path');
	const {key, mods} = gtk_accelerator_parse(utf8ToLatin1(entry.defaultAccelerator));
	const accel_path = utf8ToLatin1(entry.path);
	const info = find_in_use(model, accel_path, key, mods);
	// an empty default accelerator is always available
	if (entry.defaultAccelerator !== '' && info.in_use) return {kind: 'in-use', command: command_of(info.other_path!)};
	if (model.accel_map.gtk_accel_map_change_entry(accel_path, key, mods, true)) {
		return {kind: 'changed', accelerator: key > 0 ? latin1ToUtf8(gtk_accelerator_name(key, mods)) : ''};
	}
	return {kind: 'unchanged'};
}

// The label source of xfce_shortcuts_editor_create_contents:
// gtk_accel_map_lookup_entry of each path when the editor is built.
export function xfce_shortcuts_editor_lookup(model: XfdesktopKeyboardShortcuts, path: string): string {
	const key = model.accel_map.gtk_accel_map_lookup_entry(utf8ToLatin1(path));
	return key && key.accel_key ? latin1ToUtf8(gtk_accelerator_name(key.accel_key, key.accel_mods)) : '';
}
