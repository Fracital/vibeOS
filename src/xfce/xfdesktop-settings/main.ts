// xfdesktop 4.21.1, settings/main.c, 37729c47.
// Copyright (c) 2008 Stephan Arts, Brian Tarricone, Jerome Guelfucci;
// 2011 Jannis Pohlmann. SPDX-License-Identifier: GPL-2.0-or-later.
// One xfdesktop-settings process: the kernel allocated its PID, the window
// is that process's view, and main () returns its exit status. The help
// response runs xfce_dialog_show_help_with_version through the shared
// libxfce4ui dialogs (worker.ts helpHost).
import type { NativeCliResult, NativeCliViewHost, NativeViewOptions, XfconfChannel } from '../../vgtk/platform';
import type { ProgramMessage } from '../../vgtk';
import type { GtkProgramPlan } from './cli';
import { XfdesktopSettingsWorker, type SettingsProcess } from './worker';

export const SETTINGS_WINDOW_LAST_WIDTH = '/last/window-width';
export const SETTINGS_WINDOW_LAST_HEIGHT = '/last/window-height';
export const GTK_RESPONSE_DELETE_EVENT = -4;
export const GTK_RESPONSE_HELP = -11;

// VERSION_FULL, xfce_version_string () and COPYRIGHT_YEAR of the wasm build.
const VERSION_FULL = '4.21.1';
const XFCE_VERSION = '4.21';
const COPYRIGHT_YEAR = '2026';
const PACKAGE_BUGREPORT = 'https://gitlab.xfce.org/xfce/xfdesktop/-/issues';

// gdk_window_get_state and gtk_window_get_size at the time of the response.
export interface SettingsWindowState { width: number; height: number; maximized: boolean; fullscreen: boolean }

// xfdesktop_settings_response, the part after the HELP test: save the size
// unless maximized or fullscreen. gtk_main_quit is the caller's.
export async function xfdesktop_settings_response(channel: XfconfChannel, geometry: SettingsWindowState): Promise<void> {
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

// gtk_window_set_default_size (w, h): -1 on an axis unsets it, so that axis
// opens at its natural size; prefs_dialog's glade 640x480 is replaced.
export function xfdesktop_settings_window_options(size: {width: number; height: number}): NativeViewOptions {
	return {
		title: 'Desktop', iconName: 'org.xfce.xfdesktop', position: 'center-on-parent', resizable: true,
		...(size.width > 0 ? {width: size.width} : {}), ...(size.height > 0 ? {height: size.height} : {}),
	};
}

// The --version block of main.c 119-126.
export function xfdesktop_settings_version_text(): string {
	return 'xfdesktop-settings ' + VERSION_FULL + ' (Xfce ' + XFCE_VERSION + ')\n\n'
		+ 'Copyright (c) 2004-' + COPYRIGHT_YEAR + '\n'
		+ '\tThe Xfce development team. All rights reserved.\n\n'
		+ 'Please report bugs to <' + PACKAGE_BUGREPORT + '>.\n';
}

// main
export async function main(plan: Extract<GtkProgramPlan, {kind: 'gui'}>, proc: Omit<SettingsProcess, 'debug' | 'send'>, view: NativeCliViewHost, stopped: Promise<NativeCliResult>): Promise<NativeCliResult> {
	if (plan.values.version) {
		proc.stdout(xfdesktop_settings_version_text());
		return {code: 0};
	}
	let worker: XfdesktopSettingsWorker | undefined;
	let quit!: (result: NativeCliResult) => void;
	const done = new Promise<NativeCliResult>(resolve => { quit = resolve; });
	void stopped.then(quit);
	const settings = new XfdesktopSettingsWorker({...proc, debug: plan.values['enable-debug'] === true, send: (type, payload) => view.send(type, payload)});
	const receive = (message: ProgramMessage) => worker?.receive(message);

	// xfconf_init: the session's xfconfd answering the channel's first read.
	const xfconf_error = await settings.xfconf_init();
	if (xfconf_error !== null) {
		// xfce_message_dialog (NULL, ...) with gtk_dialog_run: any response,
		// or closing the window, ends the program with EXIT_FAILURE.
		worker = settings;
		await view.open({title: 'Desktop Settings', iconName: 'dialog-error', position: 'center', resizable: false, width: 500}, receive, () => quit({code: 1}));
		void settings.xfconf_unavailable_dialog(xfconf_error).then(() => quit({code: 1}));
		const result = await done;
		settings.dispose_dialogs();
		return result;
	}

	await settings.keyboard_shortcuts_init();
	worker = settings;
	const size = await xfdesktop_settings_default_size(settings.channel);
	settings.onQuit = () => quit({code: 0});
	// gtk_window_present before the tabs are built; a user close (delete
	// event) is response GTK_RESPONSE_DELETE_EVENT.
	await view.open(xfdesktop_settings_window_options(size), receive, async () => {
		await settings.xfdesktop_settings_response_handler(GTK_RESPONSE_DELETE_EVENT);
	});
	await settings.init();
	const result = await done;
	await settings.shutdown();
	return result;
}
