// libxfce4ui 4.21.9, xfce4-about/main.c, GPL-2.0-or-later.
// Copyright (C) 2019 Xfce Development Team.
// Worker holds icon lookup and help/URI launching; GTK widgets in main.view.ts.
// Skipped: HAVE_GLIBTOP and VENDOR_INFO branches (disabled in wasm build),
// GOptionContext GTK initialization (handled by host), GMainLoop (host lifecycle).
import type { WorkerContext, WorkerProgram, ProgramMessage } from '../../vgtk/shell';
import { aboutDialog } from './xfce4-about-dialog.ts';

export const xfceAboutInfo = [
	['xfwm4', 'org.xfce.xfwm4', 'Window Manager', 'Handles the placement of windows on the screen.'],
	['xfce4-panel', 'org.xfce.panel', 'Panel', 'Provides a home for window buttons, launchers, app menu and more.'],
	['xfdesktop', 'org.xfce.xfdesktop', 'Desktop Manager', 'Sets desktop backgrounds, handles icons and more.'],
	['thunar', 'org.xfce.thunar', 'File Manager', 'Manages your files in a modern, easy-to-use and fast way.'],
	['thunar-volman', 'org.xfce.volman', 'Volume Manager', 'Manages removable drives and media for Thunar.'],
	['xfce4-session', 'org.xfce.session', 'Session Manager', 'Saves and restores your session, handles startup, autostart and shutdown.'],
	['xfce4-settings', 'org.xfce.settings.manager', 'Settings Manager', 'Configures appearance, display, keyboard and mouse settings.'],
	['xfce4-appfinder', 'org.xfce.appfinder', 'Application Finder', 'Quickly finds and launches applications installed on your system.'],
	['xfconf', 'org.xfce.settings.editor', 'Settings Daemon', 'Stores your settings in a D-Bus-based configuration system.'],
	['garcon', 'org.xfce.garcon', 'A Menu Library', 'Implements a freedesktop.org compliant menu based on GLib and GIO.'],
	['tumbler', 'org.xfce.tumbler', 'Thumbnails Service', 'Implements the thumbnail management D-Bus specification.'],
] as const;
export const docsUrl = 'https://docs.xfce.org/xfce/';
export const docsUrlSlug = '/start';

export async function createWorker(context: WorkerContext): Promise<WorkerProgram> {
	const icons = context.services.icons;
	let disposed = false;
	let generation = 0;
	const refresh = async () => {
		const current = ++generation;
		const names: [string, number][] = [
			['xfce4-logo', 128], ['help-browser', 16], ['window-close-symbolic', 16],
			...xfceAboutInfo.map((info): [string, number] => [info[1], 32]),
		];
		const entries = await Promise.all(names.map(async ([name, size]) => {
			try { return [name, (await icons.lookup(name, size))?.url ?? '']; }
			catch { return [name, '']; }
		}));
		if (!disposed && current === generation) context.send('icons', Object.fromEntries(entries));
	};
	const unsubscribe = icons.subscribe(() => { void refresh(); });
	return {
		async receive(message: ProgramMessage) {
			if (message.type === 'ready') await refresh();
			if (message.type === 'help') await context.services.launcher.openUri('https://docs.xfce.org/');
			if (message.type === 'open-uri' && typeof message.payload === 'string') {
				const url = message.payload;
				if (url === 'https://www.xfce.org' || xfceAboutInfo.some(info => url === docsUrl + info[0] + docsUrlSlug)) {
					await context.services.launcher.openUri(url);
				}
			}
		},
		dispose() { disposed = true; unsubscribe(); },
	};
}

export const aboutWindow = { title: aboutDialog.title, width: aboutDialog.width, height: aboutDialog.height };
