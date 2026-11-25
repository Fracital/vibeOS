// xfdesktop 4.21.1, settings/main.c, 37729c47.
// Copyright (c) 2008 Stephan Arts, Brian Tarricone, Jerome Guelfucci;
// 2011 Jannis Pohlmann. SPDX-License-Identifier: GPL-2.0-or-later.
// Partial worker translation: response geometry and channel initialization.
// Pending accel_map_changed and main dialog, CLI/locale, and lifecycle until
// the background and shortcut editor translations are complete.
import type { NativeCloseGeometry, XfconfChannel } from '../../vgtk/platform';

export const SETTINGS_WINDOW_LAST_WIDTH = '/last/window-width';
export const SETTINGS_WINDOW_LAST_HEIGHT = '/last/window-height';

export async function xfdesktop_settings_response(channel: XfconfChannel, geometry: NativeCloseGeometry): Promise<void> {
	// Help is handled by the dialog's Help response without closing. Geometry
	// must be supplied by the real WM when the dialog is closed.
	if (!geometry.maximized && !geometry.fullscreen) {
		await channel.setProperty(SETTINGS_WINDOW_LAST_WIDTH, geometry.width, 'i');
		await channel.setProperty(SETTINGS_WINDOW_LAST_HEIGHT, geometry.height, 'i');
	}
}

export async function xfdesktop_settings_default_size(channel: XfconfChannel): Promise<{width: number; height: number}> {
	return {
		width: await channel.getProperty(SETTINGS_WINDOW_LAST_WIDTH, -1) ?? -1,
		height: await channel.getProperty(SETTINGS_WINDOW_LAST_HEIGHT, -1) ?? -1,
	};
}
