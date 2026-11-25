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

export interface ArrangeIconsDialog {
	confirm(question: string, title: string, icon: string): Promise<boolean>;
	error(title: string, primary: string, secondary: string): Promise<void>;
}
export async function cb_xfdesktop_icon_orientation_changed(launcher: Launcher, dialog: ArrangeIconsDialog): Promise<void> {
	const question = 'Would you like to arrange all existing\nicons according to the selected orientation?';
	if (await dialog.confirm(question, 'Arrange icons', 'view-sort-ascending')) {
		const cmd = 'xfdesktop --arrange';
		try {
			await launcher.spawn(['xfdesktop', '--arrange']);
		} catch (error) {
			await dialog.error('Launch Error', 'Unable to launch "' + cmd + '":', String(error));
		}
	}
}

export async function xfdesktop_icon_settings_init(settings: SettingsBindings): Promise<void> {
	await settings.bind({widget:'combo_icons', property:'active', path:'/desktop-icons/style', signature:'i', fallback:XFCE_DESKTOP_ICON_STYLE_FILES});
	cb_icon_style_changed(settings);
	settings.bindSensitive('combo_icons', 'box_icons_appearance_settings', v => v !== XFCE_DESKTOP_ICON_STYLE_NONE);
	settings.bindSensitive('combo_icons', 'box_icons_behavior_settings', v => v !== XFCE_DESKTOP_ICON_STYLE_NONE);
	settings.bindSensitive('combo_icons', 'tab_file_launcher_icons_content', v => v === XFCE_DESKTOP_ICON_STYLE_FILES);
	settings.bindSensitive('combo_icons', 'infobar_file_launcher_icons_disabled', v => v !== XFCE_DESKTOP_ICON_STYLE_FILES, 'visible');

	// Unlike the other controls, upstream writes icon size on a 500ms timer.
	settings.setView('spin_icon_size', 'value', await settings.channel.getProperty('/desktop-icons/icon-size', 48) ?? 48);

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
