// xfdesktop 4.21.1, settings/xfdesktop-menu-settings.c, 37729c47.
// Copyright (c) 2008 Stephan Arts, Brian Tarricone, Jerome Guelfucci;
// 2011 Jannis Pohlmann. SPDX-License-Identifier: GPL-2.0-or-later.
// All functions translated. Widget IDs and fallback states from
// settings/xfdesktop-settings-ui.glade. GObject bindings cross the worker seam.
import type { SettingsBindings } from './bindings';

export async function xfdesktop_menu_settings_init(settings: SettingsBindings): Promise<void> {
	await settings.boolean('chk_show_desktop_menu', '/desktop-menu/show', true);
	settings.bindSensitive('chk_show_desktop_menu', 'box_menu_subopts');

	await settings.boolean('chk_menu_show_app_icons', '/desktop-menu/show-icons', true);

	await settings.boolean('chk_show_winlist_menu', '/windowlist-menu/show', true);
	settings.bindSensitive('chk_show_winlist_menu', 'box_winlist_subopts');

	await settings.boolean('chk_winlist_show_app_icons', '/windowlist-menu/show-icons', true);
	await settings.boolean('chk_show_all_workspaces', '/windowlist-menu/show-all-workspaces', true);
	await settings.boolean('chk_show_winlist_sticky_once', '/windowlist-menu/show-sticky-once', false);
	await settings.boolean('chk_show_urgent_windows_section', '/windowlist-menu/show-urgent-windows-section', false);
	await settings.boolean('chk_show_add_remove_workspaces', '/windowlist-menu/show-add-remove-workspaces', true);

	await settings.boolean('chk_show_winlist_ws_names', '/windowlist-menu/show-workspace-names', true);
	settings.bindSensitive('chk_show_winlist_ws_names', 'box_winlist_names_subopts');

	await settings.boolean('chk_show_winlist_ws_submenus', '/windowlist-menu/show-submenus', false);
}
