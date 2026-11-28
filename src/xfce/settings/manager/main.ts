// xfce4-settings/xfce4-settings-manager/main.c
// Upstream aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// Copyright (c) 2008 Brian Tarricone. SPDX-License-Identifier: GPL-2.0-only
//
// Every manager is a kernel process (port.ts): its window is the view of
// that process, g_print goes to its stdout, GLib logging to its stderr, and
// the window closing ends it with status 0. The X11 SM-client-id
// workaround is not built (ENABLE_X11 is undefined).

import type { NativeCloseGeometry, NativeViewOptions, PlatformServices } from '../../../vgtk/platform';
import type { NativeCliResult, NativeCliViewHost } from '../../../vgtk/platform/cli';
import type { ProgramMessage } from '../../../vgtk/shell';
import { managerVersion, optionError, planManagerProgram } from './cli';
import { gLogFormat, type GLogLevel } from './gmessages';
import { XfceSettingsManagerDialog } from './xfce-settings-manager-dialog';

/** What main () sees of its process. */
export interface ManagerInvocation {
	argv: readonly string[];
	env: Readonly<Record<string, string>>;
	cwd: string;
	pid: number;
	/** isatty (2), for GLib's log colors. */
	stderrIsTty: boolean;
	write(fd: 1 | 2, text: string): void;
	/** Resolves with the wait status a signal imposes. */
	terminated: Promise<NativeCliResult>;
	now?: () => Date;
}

// SIGABRT: g_log aborts on a fatal level
const SIGABRT = 6;

// dialog.c set_title (NULL, NULL); the desktop id names the vibeOS window
// group of xfce4-settings-manager.desktop.
export function managerWindow(width: number, height: number): NativeViewOptions {
	return { title: 'Settings', iconName: 'org.xfce.settings.manager', desktopId: 'xfce4-settings-manager.desktop', width, height };
}

// main.c main
export async function main(io: ManagerInvocation, services: PlatformServices, view?: NativeCliViewHost): Promise<NativeCliResult> {
	const plan = planManagerProgram(io.argv, io.env, io.now);
	io.write(2, plan.stderr);
	if (plan.kind === 'exit') {
		io.write(1, plan.stdout);
		return { code: plan.code };
	}
	// gtk_init_with_args fails in its post-parse hook without a display,
	// before the --version check
	if (!view) {
		const failed = optionError('Cannot open display: ');
		io.write(1, failed.stdout);
		io.write(2, failed.stderr);
		return { code: failed.code ?? 1 };
	}
	if (plan.values.version === true) {
		io.write(1, managerVersion);
		return { code: 0 };
	}
	let finish!: (result: NativeCliResult) => void;
	const done = new Promise<NativeCliResult>(resolve => { finish = resolve; });
	void io.terminated.then(finish);
	let aborted = false;
	const log = (level: GLogLevel, domain: string, message: string) => {
		io.write(2, gLogFormat({ prgname: plan.prgname, pid: io.pid, color: io.stderrIsTty, now: io.now }, level, domain, message));
		// --g-fatal-warnings: g_log_set_always_fatal (WARNING | CRITICAL)
		if (plan.gtk.fatalWarnings && level !== 'message') {
			aborted = true;
			finish({ signal: SIGABRT });
		}
	};
	// g_setenv ("GDK_CORE_DEVICE_EVENTS", "1", TRUE): every spawned dialog
	// inherits it
	const env = { ...io.env, GDK_CORE_DEVICE_EVENTS: '1' };
	let dialog: XfceSettingsManagerDialog;
	try {
		dialog = new XfceSettingsManagerDialog(services, (type, payload) => view.send(type, payload), { env, cwd: io.cwd, log, prgname: plan.prgname });
	} catch (error) {
		// xfconf_init: the channel is this process's xfconf connection
		log('critical', 'xfce4-settings-manager', 'Failed to connect to Xfconf daemon: ' + (error instanceof Error ? error.message : String(error)));
		return aborted ? { signal: SIGABRT } : { code: 1 };
	}
	try {
		await dialog.init();
		if (aborted) return await done;
		const receive = async ({ type, payload }: ProgramMessage) => {
			const data = payload as { id?: unknown; response?: unknown; active?: unknown } | undefined;
			if (type === 'ready') {
				view.send('button-icons', await dialog.buttonIcons());
				dialog.publish();
			} else if (type === 'filter' && typeof payload === 'string') dialog.entryChanged(payload);
			else if (type === 'entry-key' && typeof payload === 'string') await dialog.entryKeyPress(payload);
			else if (type === 'activate' && typeof payload === 'string') await dialog.itemActivated(payload);
			else if (type === 'help') await dialog.response(-11);
			else if (type === 'dialog-response' && typeof data?.id === 'number' && typeof data.response === 'number') dialog.dialogResponse(data.id, data.response);
			else if (type === 'dialog-toggled' && typeof data?.id === 'number' && typeof data.active === 'boolean') dialog.dialogToggled(data.id, data.active);
		};
		// The Close button, Escape, Ctrl+W and the WM close all end in the
		// delete or close response: save the WM's size, destroy, gtk_main_quit.
		const closed = async (geometry?: NativeCloseGeometry) => {
			if (await dialog.response(-4, geometry)) finish({ code: 0 });
		};
		await view.open(managerWindow(dialog.width, dialog.height), receive, closed);
		const name = plan.values.dialog;
		if (typeof name === 'string' && !await dialog.showDialog(name)) log('message', 'xfce4-settings-manager', 'Dialog "' + name + '" not found.');
		return await done;
	} finally {
		dialog.finalize();
		await view.close();
	}
}
