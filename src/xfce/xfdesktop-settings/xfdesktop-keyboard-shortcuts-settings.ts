// xfdesktop 4.21.1, settings/xfdesktop-keyboard-shortcuts-settings.c, 37729c47.
// Copyright (c) 2024 Brian Tarricone. SPDX-License-Identifier: GPL-2.0-or-later.
// Four sections in upstream order; libxfce4ui editor callbacks are translated
// in xfce-shortcuts-editor.ts and xfce-shortcuts-editor.view.ts.
import { sections, type DesktopAccelerators } from './xfdesktop-keyboard-shortcuts';
export function xfdesktop_keyboard_shortcut_settings_init(model:DesktopAccelerators){
	return sections.map(section=>({name:section.name,entries:section.entries.map(entry=>({...entry,accelerator:model.values.get(entry.path)??''}))}));
}
