// xfdesktop 4.21.1, settings/xfdesktop-file-icon-settings.c, 37729c47.
// Copyright (c) 2008 Stephan Arts, Brian Tarricone, Jerome Guelfucci;
// 2011 Jannis Pohlmann. SPDX-License-Identifier: GPL-2.0-or-later.
// All worker model functions translated. GtkCellRendererToggle/tree view
// composite column rendering depends on the vgtk widget contract.
import type { IconLookup, XfconfChannel } from '../../vgtk/platform';
import type { SettingsBindings } from './bindings';

const DESKTOP_ICONS_SHOW_REMOVABLE = '/desktop-icons/file-icons/show-removable';
export interface SpecialIconRow {
	name: string;
	iconNames: string[];
	iconUrl?: string;
	property: string;
	enabled: boolean;
	sensitive: boolean;
	children: SpecialIconRow[];
}

export async function cb_special_icon_toggled(channel: XfconfChannel, model: SpecialIconRow[], path: number[]): Promise<boolean> {
	let row: SpecialIconRow | undefined;
	let rows = model;
	for (const index of path) {
		row = rows[index];
		if (!row) return false;
		rows = row.children;
	}
	if (!row || !row.sensitive) return false;
	const show_icon = !row.enabled;
	await channel.setProperty(row.property, show_icon, 'b');
	row.enabled = show_icon;
	if (row.property === DESKTOP_ICONS_SHOW_REMOVABLE) {
		for (const child of row.children) child.sensitive = show_icon;
	}
	return true;
}

export async function special_icon_list_init(channel: XfconfChannel, lookup: IconLookup): Promise<SpecialIconRow[]> {
	const icons: [string, string[], string, boolean][] = [
		['Home', ['user-home','gnome-fs-desktop'], '/desktop-icons/file-icons/show-home', true],
		['File System', ['drive-harddisk','gnome-dev-harddisk'], '/desktop-icons/file-icons/show-filesystem', true],
		['Trash', ['user-trash','gnome-fs-trash-empty'], '/desktop-icons/file-icons/show-trash', true],
		['Devices', ['drive-harddisk','drive-removable-media'], DESKTOP_ICONS_SHOW_REMOVABLE, true],
		['Network Shares', ['gtk-network','gnome-dev-network'], '/desktop-icons/file-icons/show-network-removable', true],
		['Removable Disks and Drives', ['drive-harddisk-usb','gnome-dev-removable-usb'], '/desktop-icons/file-icons/show-device-removable', true],
		['Fixed Disks and Drives', ['drive-harddisk-system','drive-harddisk'], '/desktop-icons/file-icons/show-device-fixed', true],
		['Other Devices', ['multimedia-player','phone'], '/desktop-icons/file-icons/show-unknown-removable', true],
	];
	const REMOVABLE_DEVICES = 4;
	const removable_devices_enabled = await channel.getProperty(DESKTOP_ICONS_SHOW_REMOVABLE, true) ?? true;
	const model: SpecialIconRow[] = [];
	for (const [i, [name, iconNames, property, state]] of icons.entries()) {
		let iconUrl: string | undefined;
		for (const iconName of iconNames) {
			const icon = await lookup.lookup(iconName, 16);
			if (icon) { iconUrl = icon.url; break; }
		}
		const row: SpecialIconRow = {
			name, iconNames, iconUrl, property,
			enabled: await channel.getProperty(property, state) ?? state,
			sensitive: i < REMOVABLE_DEVICES || removable_devices_enabled,
			children: [],
		};
		if (i < REMOVABLE_DEVICES) model.push(row);
		else model[REMOVABLE_DEVICES - 1].children.push(row);
	}
	return model;
}

export async function xfdesktop_file_icon_settings_init(settings: SettingsBindings, icons: IconLookup): Promise<SpecialIconRow[]> {
	await settings.boolean('chk_show_hidden_files', '/desktop-icons/show-hidden-files', false);
	await settings.boolean('chk_show_thumbnails', '/desktop-icons/show-thumbnails', true);
	await settings.boolean('chk_show_delete_option', '/desktop-menu/show-delete', true);
	await settings.boolean('chk_sort_folders_before_files', '/desktop-icons/sort-folders-before-files', true);

	await settings.boolean('chk_show_emblems', '/desktop-icons/show-emblems', true);
	await settings.boolean('chk_show_unreadable_emblem', '/desktop-icons/show-unreadable-emblem', true);
	await settings.boolean('chk_show_readonly_emblem', '/desktop-icons/show-readonly-emblem', true);
	await settings.boolean('chk_show_user_assigned_emblem', '/desktop-icons/show-user-assigned-emblem', true);
	await settings.boolean('chk_show_symlink_emblem', '/desktop-icons/show-symlink-emblem', true);

	settings.bindSensitive('chk_show_emblems', 'chk_show_user_assigned_emblem');
	settings.bindSensitive('chk_show_emblems', 'chk_show_unreadable_emblem');
	settings.bindSensitive('chk_show_emblems', 'chk_show_readonly_emblem');
	settings.bindSensitive('chk_show_emblems', 'chk_show_symlink_emblem');

	return special_icon_list_init(settings.channel, icons);
}
