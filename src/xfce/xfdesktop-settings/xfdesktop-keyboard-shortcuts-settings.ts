// xfdesktop 4.21.1, settings/xfdesktop-keyboard-shortcuts-settings.c, 37729c47.
// Copyright (c) 2024 Brian Tarricone. SPDX-License-Identifier: GPL-2.0-or-later.
// The four getters register their entries in the accel map, then the
// editor is built from the map as it is at that moment. The view builds
// the libxfce4ui XfceShortcutsEditor from these sections.
import type { XfdesktopKeyboardShortcuts } from './xfdesktop-keyboard-shortcuts';
import { gtkAcceleratorName } from '../../vgtk/widgets/gtkAccelerator';
import { latin1ToUtf8, utf8ToLatin1 } from './glib/gstrfuncs';

// xfce_shortcuts_editor_create_contents: gtk_accel_map_lookup_entry of each
// path when the editor is built, as an accelerator name ('' for none)
export function xfce_shortcuts_editor_lookup(model: XfdesktopKeyboardShortcuts, path: string): string {
	const key = model.accel_map.gtk_accel_map_lookup_entry(utf8ToLatin1(path));
	return key && key.accel_key ? latin1ToUtf8(gtkAcceleratorName(key.accel_key, key.accel_mods)) : '';
}

// xfdesktop_keyboard_shortcut_settings_init
export function xfdesktop_keyboard_shortcut_settings_init(model: XfdesktopKeyboardShortcuts) {
	const sections = model.xfdesktop_get_actions();
	return sections.map(section => ({name: section.name, entries: section.entries.map(entry => ({...entry, accelerator: xfce_shortcuts_editor_lookup(model, entry.path)}))}));
}
