// xfdesktop 4.21.1, settings/xfdesktop-icon-settings.c, 37729c47.
// Copyright (c) 2008 Stephan Arts, Brian Tarricone, Jerome Guelfucci;
// 2011 Jannis Pohlmann. SPDX-License-Identifier: GPL-2.0-or-later.
// All functions translated to worker settings and dialog intents. This build
// has ENABLE_FILE_ICONS. RGBA writes require the vgtk typed array API.
import type { Launcher } from '../../vgtk/platform';
import type { SettingsBindings } from './bindings';

export const XFCE_DESKTOP_ICON_STYLE_NONE = 0;
export const XFCE_DESKTOP_ICON_STYLE_WINDOWS = 1;
export const XFCE_DESKTOP_ICON_STYLE_FILES = 2;

export function cb_icon_style_changed(settings: SettingsBindings): void {
	const style = settings.get('combo_icons');
	settings.setView('box_icons_appearance_settings', 'sensitive', style !== XFCE_DESKTOP_ICON_STYLE_NONE);
	settings.setView('box_icons_behavior_settings', 'sensitive', style !== XFCE_DESKTOP_ICON_STYLE_NONE);
	settings.setView('tab_file_launcher_icons_content', 'sensitive', style === XFCE_DESKTOP_ICON_STYLE_FILES);
	settings.setView('infobar_file_launcher_icons_disabled', 'visible', style !== XFCE_DESKTOP_ICON_STYLE_FILES);
}

export interface IconSizeTimer {
	timer?: ReturnType<typeof setTimeout>;
	value: number;
}

export async function xfdesktop_spin_icon_size_timer(settings: SettingsBindings, state: IconSizeTimer): Promise<void> {
	state.timer = undefined;
	await settings.channel.setProperty('/desktop-icons/icon-size', state.value, 'u');
}

export function cb_xfdesktop_spin_icon_size_changed(settings: SettingsBindings, state: IconSizeTimer, value: number, onError: (error: unknown) => void): void {
	if (state.timer !== undefined) clearTimeout(state.timer);
	state.value = value;
	state.timer = setTimeout(() => void xfdesktop_spin_icon_size_timer(settings, state).catch(onError), 500);
}

// xfce_dialog_confirm and xfce_message_dialog (libxfce4ui xfce-dialogs.c),
// run modally by the worker's dialog host.
export interface ArrangeIconsDialog {
	xfce_dialog_confirm(stock_id: string, confirm_label: string, secondary_text: string | null, primary_text: string): Promise<boolean>;
	xfce_message_dialog(title: string | null, icon_stock_id: string, primary_text: string, secondary_text: string | null, buttons: {stock_id: string; label: string; response: number}[]): Promise<number>;
}
export const GTK_RESPONSE_ACCEPT = -3;

// cb_xfdesktop_icon_orientation_changed, the "changed" handler of
// combo_orientation. It runs before the combo's notify::active, so the
// caller writes /desktop-icons/gravity only after this returns.
export async function cb_xfdesktop_icon_orientation_changed(launcher: Launcher, dialog: ArrangeIconsDialog): Promise<void> {
	const question = 'Would you like to arrange all existing\nicons according to the selected orientation?';
	if (await dialog.xfce_dialog_confirm('view-sort-ascending', 'Arrange icons', null, question)) {
		const cmd = 'xfdesktop --arrange';
		try {
			// g_spawn_command_line_async: argv from g_shell_parse_argv, PATH lookup.
			await launcher.spawn(['xfdesktop', '--arrange']);
		} catch (error) {
			const primary = 'Unable to launch "' + cmd + '":';
			await dialog.xfce_message_dialog('Launch Error', 'dialog-error', primary, error instanceof Error ? error.message : String(error),
				[{stock_id: 'window-close', label: '_Close', response: GTK_RESPONSE_ACCEPT}]);
		}
	}
}

// gtk_spin_button_set_value on the 16..192 adjustment clamps the value.
export const spin_icon_size_clamp = (value: number) => Math.min(192, Math.max(16, value));

export async function xfdesktop_icon_settings_init(settings: SettingsBindings, icon_size_timer?: IconSizeTimer, onError: (error: unknown) => void = () => {}): Promise<void> {
	await settings.bind({widget:'combo_icons', property:'active', path:'/desktop-icons/style', signature:'i', fallback:XFCE_DESKTOP_ICON_STYLE_FILES});
	cb_icon_style_changed(settings);
	settings.bindSensitive('combo_icons', 'box_icons_appearance_settings', v => v !== XFCE_DESKTOP_ICON_STYLE_NONE);
	settings.bindSensitive('combo_icons', 'box_icons_behavior_settings', v => v !== XFCE_DESKTOP_ICON_STYLE_NONE);
	settings.bindSensitive('combo_icons', 'tab_file_launcher_icons_content', v => v === XFCE_DESKTOP_ICON_STYLE_FILES);
	settings.bindSensitive('combo_icons', 'infobar_file_launcher_icons_disabled', v => v !== XFCE_DESKTOP_ICON_STYLE_FILES, 'visible');

	// Unlike the other controls, upstream writes icon size on a 500ms timer.
	// value-changed is connected before gtk_spin_button_set_value, so a stored
	// size other than the glade 48 starts that timer and is written back.
	const stored = Number(await settings.channel.getProperty('/desktop-icons/icon-size', 48) ?? 48);
	const icon_size = spin_icon_size_clamp(stored);
	settings.setView('spin_icon_size', 'value', icon_size);
	if (icon_size_timer && icon_size !== 48) cb_xfdesktop_spin_icon_size_changed(settings, icon_size_timer, icon_size, onError);

	await settings.boolean('chk_custom_font_size', '/desktop-icons/use-custom-font-size', false);
	await settings.bind({widget:'spin_font_size', property:'value', path:'/desktop-icons/font-size', signature:'d', fallback:12});
	settings.bindSensitive('chk_custom_font_size', 'spin_font_size');

	await settings.boolean('chk_custom_font_color', '/desktop-icons/use-custom-label-text-color', false);
	await settings.bind({widget:'btn_custom_font_color', property:'rgba', path:'/desktop-icons/label-text-color', signature:'av', fallback:[1,1,1,1]});
	settings.bindSensitive('chk_custom_font_color', 'btn_custom_font_color');

	await settings.boolean('chk_custom_label_bg_color', '/desktop-icons/use-custom-label-background-color', false);
	await settings.bind({widget:'btn_custom_label_bg_color', property:'rgba', path:'/desktop-icons/label-background-color', signature:'av', fallback:[0,0,0,0.5]});
	settings.bindSensitive('chk_custom_label_bg_color', 'btn_custom_label_bg_color');

	await settings.boolean('chk_show_tooltips', '/desktop-icons/show-tooltips', true);
	await settings.bind({widget:'spin_tooltip_size', property:'value', path:'/desktop-icons/tooltip-size', signature:'d', fallback:64});
	settings.bindSensitive('chk_show_tooltips', 'spin_tooltip_size');

	await settings.bind({widget:'combo_orientation', property:'active', path:'/desktop-icons/gravity', signature:'i', fallback:0});
	await settings.boolean('primary', '/desktop-icons/primary', false);

	await settings.boolean('chk_single_click', '/desktop-icons/single-click', false);
	await settings.boolean('chk_single_click_underline', '/desktop-icons/single-click-underline-hover', false);
	settings.bindSensitive('chk_single_click', 'chk_single_click_underline');

	await settings.boolean('chk_confirm_icon_sorting', '/desktop-icons/confirm-sorting', true);
}
