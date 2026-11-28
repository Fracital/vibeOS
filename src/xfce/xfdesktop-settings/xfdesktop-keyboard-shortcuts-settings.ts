// xfdesktop 4.21.1, settings/xfdesktop-keyboard-shortcuts-settings.c, 37729c47.
// Copyright (c) 2024 Brian Tarricone. SPDX-License-Identifier: GPL-2.0-or-later.
// The four getters register their entries in the accel map, then the
// editor is built from the map as it is at that moment. The view builds
// the GTK widgets in xfce-shortcuts-editor.view.ts.
import type { XfdesktopKeyboardShortcuts } from './xfdesktop-keyboard-shortcuts';
import { xfce_shortcuts_editor_lookup } from './xfce-shortcuts-editor';

// xfdesktop_keyboard_shortcut_settings_init
export function xfdesktop_keyboard_shortcut_settings_init(model: XfdesktopKeyboardShortcuts) {
	const sections = model.xfdesktop_get_actions();
	return sections.map(section => ({name: section.name, entries: section.entries.map(entry => ({...entry, accelerator: xfce_shortcuts_editor_lookup(model, entry.path)}))}));
}
