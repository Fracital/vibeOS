// xfdesktop 4.21.1, settings/xfdesktop-background-settings.c, 37729c47.
// Copyright (c) 2008 Stephan Arts, Brian Tarricone, Jerome Guelfucci;
// 2011 Jannis Pohlmann. SPDX-License-Identifier: GPL-2.0-or-later.
// Worker model translation, in C function order. Pending: GtkFileChooserButton
// creation (create_file_chooser_button), GdkPixbuf/Cairo preview rendering
// (xfdesktop_settings_free_pdata, xfdesktop_settings_do_single_preview,
// xfdesktop_settings_create_previews, xfdesktop_settings_add_file_to_queue,
// cb_thumbnail_ready, xfdesktop_settings_queue_preview, image_list_compare,
// xfdesktop_settings_image_iconview_add, dir_data_free, cb_enumerator_file_ready,
// xfdesktop_image_list_add_dir, stop_image_loading, update_icon_view_model,
// cb_folder_selection_changed, cb_folder_apply_clicked,
// xfdesktop_settings_update_iconview_folder, last_image_changed,
// xfdesktop_settings_setup_image_iconview), GDK/XFW window tracking and full
// init/destroy (cb_update_background_tab, cb_workspace_changed, is_our_window,
// cb_window_opened, cb_active_window_changed, cb_monitor_changed,
// cb_workspace_group_created, cb_workspace_count_changed, workspace_tracking_init,
// xfdesktop_background_settings_init, xfdesktop_background_settings_destroy).
// Video callbacks are excluded by the actual WASM -Dvideo-backdrop=false.
import type { FileSystem, XfconfChannel, WorkspaceInfo } from '../../vgtk/platform';
import type { MonitorInfo } from '../../vgtk/display';
import type { SettingsBindings } from './bindings';

export const DEFAULT_BACKDROP = '/usr/share/backgrounds/xfce/xfce-verticals.png';
export const SINGLE_WORKSPACE_MODE = '/backdrop/single-workspace-mode';
export const SINGLE_WORKSPACE_NUMBER = '/backdrop/single-workspace-number';
export enum ImageStyle { None, Centered, Tiled, Stretched, Scaled, Zoomed, SpanningScreens }
export enum ColorStyle { Solid, HorizontalGradient, VerticalGradient, Transparent }
export enum Period { Seconds, Minutes, Hours, Startup, Hourly, Daily, Chronological }
export interface BackgroundTarget {
	screen: number;
	monitor: number;
	workspace: number;
	monitor_name: string | null;
}
export interface XfdesktopBackgroundSettings extends BackgroundTarget {
	settings: SettingsBindings;
	image_list_loaded: boolean;
	selected_items: string[];
	last_image_signal_id?: number;
}

const childPath = (dir: string, name: string) => dir.replace(/\/$/, '') + '/' + name;
const dirname = (file: string) => file.slice(0, file.lastIndexOf('/')) || '/';

export async function path_has_image_files(fs: FileSystem, dir: string): Promise<boolean> {
	let entries: string[];
	try { entries = await fs.readDir(dir); } catch { return false; }
	for (const entry of entries) {
		try {
			const file_info = await fs.stat(childPath(dir, entry));
			if (file_info.mimeType?.startsWith('image/')) return true;
		} catch { /* entry removed while enumerating */ }
	}
	return false;
}

export function xfdesktop_g_file_compare(a: string, b: string): number {
	return a.replace(/\/+$/, '') === b.replace(/\/+$/, '') ? 0 : -1;
}

export async function find_background_directories(fs: FileSystem, env: Readonly<Record<string, string>>): Promise<string[]> {
	const directories: string[] = [];
	const dataHome = env.XDG_DATA_HOME || childPath(env.HOME || '/home/user', '.local/share');
	const dataDirs = [dataHome, ...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean)];
	for (const suffix of ['backgrounds/xfce', 'backgrounds']) {
		for (const dataDir of dataDirs) {
			const dir = childPath(dataDir, suffix);
			if (await path_has_image_files(fs, dir) && !directories.some(d => xfdesktop_g_file_compare(d, dir) === 0)) directories.push(dir);
		}
	}
	const parent = dirname(DEFAULT_BACKDROP);
	if (!directories.some(d => xfdesktop_g_file_compare(d, parent) === 0)) directories.unshift(parent);
	return directories;
}

export function find_workspace_by_number(workspaces: readonly WorkspaceInfo[], workspace_num: number): WorkspaceInfo | undefined {
	return workspaces[workspace_num];
}

export function workspace_count_total(workspaces: readonly WorkspaceInfo[]): number {
	return workspaces.length;
}

export function xfdesktop_settings_update_iconview_frame_name(
	target: BackgroundTarget, workspace: WorkspaceInfo, nMonitors: number, nWorkspaces: number, applyToAll: boolean,
): { label: string; infobar: string | null } {
	if (nMonitors > 1) {
		const monitor = 'Monitor ' + target.monitor + (target.monitor_name !== null ? ' (' + target.monitor_name + ')' : '');
		if (applyToAll) return {label: 'Wallpaper for ' + monitor, infobar: 'Move this dialog to the display you want to edit the settings for.'};
		return {label: 'Wallpaper for ' + workspace.name + ' on ' + monitor, infobar: 'Move this dialog to the display and workspace you want to edit the settings for.'};
	}
	if (applyToAll || nWorkspaces === 1) return {label:'Wallpaper for my desktop', infobar:null};
	return {label:'Wallpaper for ' + workspace.name, infobar:'Move this dialog to the workspace you want to edit the settings for.'};
}

export function xfdesktop_settings_generate_per_workspace_binding_string(background_settings: BackgroundTarget, property: string): string {
	const {screen, monitor, workspace, monitor_name} = background_settings;
	const buf = '/backdrop/screen' + screen + '/monitor' + (monitor_name ?? monitor) + '/workspace' + workspace + '/' + property;
	// xfdesktop_remove_whitspaces removes spaces and tabs, not all Unicode whitespace.
	return monitor_name === null ? buf : buf.replace(/[ \t]/g, '');
}

export function xfdesktop_settings_generate_old_binding_string(background_settings: BackgroundTarget, property: string): string {
	return '/backdrop/screen' + background_settings.screen + '/monitor' + background_settings.monitor + '/' + property;
}

export async function xfdesktop_settings_get_backdrop_image(background_settings: BackgroundTarget, channel: XfconfChannel): Promise<string> {
	const property = xfdesktop_settings_generate_per_workspace_binding_string(background_settings, 'last-image');
	let last_image = await channel.getProperty<string>(property);
	if (last_image == null) {
		const old_property = xfdesktop_settings_generate_old_binding_string(background_settings, 'image-path');
		last_image = await channel.getProperty<string>(old_property, DEFAULT_BACKDROP);
	}
	return last_image ?? DEFAULT_BACKDROP;
}

export async function cb_image_selection_changed(background_settings: XfdesktopBackgroundSettings): Promise<void> {
	if (background_settings.image_list_loaded) return;
	const filename = background_settings.selected_items[0];
	if (filename === undefined) return;
	const {settings} = background_settings;
	settings.setView('btn_folder_apply', 'visible', false);
	// Snapshot target before awaiting the old image, so moving the settings
	// window during the lookup does not redirect the write.
	const target: BackgroundTarget = {...background_settings};
	const current_filename = await xfdesktop_settings_get_backdrop_image(target, settings.channel);
	if (current_filename !== filename) {
		const buf = xfdesktop_settings_generate_per_workspace_binding_string(target, 'last-image');
		await settings.channel.setProperty(buf, filename, 's');
	}
}

export function update_backdrop_random_order_chkbox(background_settings: XfdesktopBackgroundSettings): void {
	const {settings} = background_settings;
	const sensitive = settings.get('combo_cycle_backdrop_period', 'sensitive') === true
		&& settings.get('combo_cycle_backdrop_period') !== Period.Chronological;
	settings.setView('chk_random_backdrop_order', 'sensitive', sensitive);
}

export function update_backdrop_cycle_spinbox(background_settings: XfdesktopBackgroundSettings): void {
	const {settings} = background_settings;
	const period = settings.get('combo_cycle_backdrop_period');
	const sensitive = settings.get('combo_cycle_backdrop_period', 'sensitive') === true
		&& (period === Period.Seconds || period === Period.Minutes || period === Period.Hours);
	settings.setView('spin_backdrop_time', 'sensitive', sensitive);
}

export function cb_combo_backdrop_cycle_period_change(background_settings: XfdesktopBackgroundSettings): void {
	update_backdrop_cycle_spinbox(background_settings);
	update_backdrop_random_order_chkbox(background_settings);
}

export function cb_xfdesktop_chk_cycle_backdrop_toggled(background_settings: XfdesktopBackgroundSettings): void {
	const {settings} = background_settings;
	const sensitive = settings.get('chk_cycle_backdrop') === true;
	settings.setView('combo_cycle_backdrop_period', 'sensitive', sensitive);
	update_backdrop_cycle_spinbox(background_settings);
	update_backdrop_random_order_chkbox(background_settings);
	if (!sensitive) settings.setView('btn_folder_apply', 'visible', false);
	else if (!background_settings.selected_items.length) settings.setView('btn_folder_apply', 'visible', true);
}

export function cb_xfdesktop_combo_image_style_changed(background_settings: XfdesktopBackgroundSettings): void {
	const {settings} = background_settings;
	if (settings.get('combo_style') === ImageStyle.None) {
		settings.setView('iconview_imagelist', 'sensitive', false);
		settings.setView('iconview_imagelist', 'tooltip-column', -1);
		settings.setView('iconview_imagelist', 'tooltip-text', 'Image selection is unavailable while the image style is set to None.');
	} else {
		settings.setView('iconview_imagelist', 'sensitive', true);
		if (settings.get('iconview_imagelist', 'tooltip-column') === -1) {
			settings.setView('iconview_imagelist', 'tooltip-text', '');
			settings.setView('iconview_imagelist', 'tooltip-column', 2); // COL_NAME
		}
	}
}

export function cb_xfdesktop_combo_color_changed(background_settings: XfdesktopBackgroundSettings): void {
	const {settings} = background_settings;
	const color = settings.get('combo_colors');
	if (color === ColorStyle.Solid) {
		settings.setView('color1_btn', 'sensitive', true);
		settings.setView('color2_btn', 'sensitive', false);
	} else if (color === ColorStyle.Transparent) {
		settings.setView('color1_btn', 'sensitive', false);
		settings.setView('color2_btn', 'sensitive', false);
	} else {
		settings.setView('color1_btn', 'sensitive', true);
		settings.setView('color2_btn', 'sensitive', true);
	}
}

// C xfdesktop_settings_background_tab_change_bindings, lines 1219-1443.
// Per-target legacy fallback and connection order are retained. The view
// applies sensitivity callbacks on snapshot/change, not on xfconf I/O.
export async function xfdesktop_settings_background_tab_change_bindings(background_settings: XfdesktopBackgroundSettings, remove_binding: boolean, lastImageChanged: () => void = () => {}): Promise<void> {
	const {settings} = background_settings;
	const channel = settings.channel;
	const target: BackgroundTarget = {...background_settings};
	const path = (property: string) => xfdesktop_settings_generate_per_workspace_binding_string(target, property);
	const old = (property: string) => xfdesktop_settings_generate_old_binding_string(target, property);
	const widgets = [
		['combo_style','active'], ['combo_colors','active'], ['color1_btn','rgba'], ['color2_btn','rgba'],
		['chk_cycle_backdrop','active'], ['combo_cycle_backdrop_period','active'], ['spin_backdrop_time','value'],
		['chk_random_backdrop_order','active'],
	] as const;
	if (remove_binding) {
		for (const [widget, property] of widgets) settings.unbind(widget, property);
		if (background_settings.last_image_signal_id !== undefined) {
			channel.disconnect(background_settings.last_image_signal_id);
			background_settings.last_image_signal_id = undefined;
		}
		return;
	}

	const oldStyle = await channel.getProperty(old('image-style'), ImageStyle.Zoomed) ?? ImageStyle.Zoomed;
	// xfce_translate_image_styles() in common/xfdesktop-common.c.
	const image_style = oldStyle <= 0 || oldStyle > ImageStyle.SpanningScreens ? ImageStyle.Stretched : oldStyle;
	await settings.bind({widget:'combo_style',property:'active',path:path('image-style'),signature:'i',fallback:image_style});
	cb_xfdesktop_combo_image_style_changed(background_settings);

	background_settings.last_image_signal_id = channel.connect('property-changed::' + path('last-image'), lastImageChanged);

	const oldColor = await channel.getProperty(old('color-style'), ColorStyle.Solid) ?? ColorStyle.Solid;
	const color_style = oldColor < 0 || oldColor > ColorStyle.Transparent ? ColorStyle.Solid : oldColor;
	await settings.bind({widget:'combo_colors',property:'active',path:path('color-style'),signature:'i',fallback:color_style});
	cb_xfdesktop_combo_color_changed(background_settings);

	const defaultColor = [0.5,0.5,0.5,1];
	await settings.bind({widget:'color1_btn',property:'rgba',path:path('rgba1'),signature:'av',fallback:await channel.getProperty(old('rgba1'),defaultColor) ?? defaultColor});
	await settings.bind({widget:'color2_btn',property:'rgba',path:path('rgba2'),signature:'av',fallback:await channel.getProperty(old('rgba2'),defaultColor) ?? defaultColor});

	await settings.boolean('chk_cycle_backdrop',path('backdrop-cycle-enable'),false);
	await settings.bind({widget:'combo_cycle_backdrop_period',property:'active',path:path('backdrop-cycle-period'),signature:'i',fallback:Period.Minutes});
	cb_combo_backdrop_cycle_period_change(background_settings);
	await settings.bind({widget:'spin_backdrop_time',property:'value',path:path('backdrop-cycle-timer'),signature:'u',fallback:10});
	await settings.boolean('chk_random_backdrop_order',path('backdrop-cycle-random-order'),false);
	cb_xfdesktop_chk_cycle_backdrop_toggled(background_settings);
}

export async function xfdesktop_settings_get_active_workspace(channel: XfconfChannel, windowWorkspace: number | null, active_workspace: number, n_workspaces: number, disableSingleWorkspace: () => void | Promise<void>): Promise<number> {
	const workspace_num = windowWorkspace ?? active_workspace;
	if (await channel.getProperty(SINGLE_WORKSPACE_MODE, true)) {
		const single_workspace_num = await channel.getProperty(SINGLE_WORKSPACE_NUMBER, 0) ?? 0;
		if (single_workspace_num < n_workspaces) return single_workspace_num;
		await disableSingleWorkspace();
	}
	return workspace_num;
}

export function combobox_allow_only_supported_image_styles(target: BackgroundTarget, n_monitors: number): boolean[] {
	const sensitive = [true,true,true,true,true,true,true];
	sensitive[ImageStyle.SpanningScreens] = target.monitor === 0 && n_monitors > 1;
	return sensitive;
}

export function show_only_supported_settings(target: BackgroundTarget, n_monitors: number): boolean[] {
	return combobox_allow_only_supported_image_styles(target, n_monitors);
}

export function get_monitor_name_from_gtk_widget(monitor: MonitorInfo | undefined): string {
	// Match port-xfdesktop's current compatibility mapping until DisplayInfo
	// supplies the actual connector. The host's only synthetic monitor is viewport.
	return monitor ? (monitor as MonitorInfo & {connector?: string}).connector ?? (monitor.id === 'viewport' ? 'Broadway-0' : monitor.id) : 'default';
}

export async function cb_xfdesktop_chk_apply_to_all(background_settings: XfdesktopBackgroundSettings, active: boolean, activeWorkspace: () => Promise<number>, updateBackgroundTab: () => void | Promise<void>, updateFrameName: () => void): Promise<void> {
	const {settings} = background_settings;
	await settings.channel.setProperty(SINGLE_WORKSPACE_MODE, active, 'b');
	if (active) {
		if (background_settings.workspace < 0) background_settings.workspace = await activeWorkspace();
		if (background_settings.workspace >= 0) await settings.channel.setProperty(SINGLE_WORKSPACE_NUMBER, background_settings.workspace, 'i');
	} else {
		await updateBackgroundTab();
	}
	updateFrameName();
}
