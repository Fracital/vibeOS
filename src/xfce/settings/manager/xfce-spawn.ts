// libxfce4ui 4.21.9 libxfce4ui/xfce-spawn.c: xfce_spawn_process and
// _xfce_spawn_command_line on a non-X11 (Broadway) display, as
// xfce_spawn_command_line (screen, command, FALSE, snotify, TRUE, &error)
// runs it for the settings manager. SPDX-License-Identifier: LGPL-2.0-or-later
//
// Not translated: the libstartup-notification sequence and $DISPLAY
// rewrite (HAVE_LIBSTARTUP_NOTIFICATION is only set for X11), and the
// background_process_call child setup, which only runs when child_process
// is FALSE.
import type { Launcher } from '../../../vgtk/platform';
import { gShellParseArgv } from './gshell';
import { gFindProgramInPath, type ProgramLookup } from './gutils';

export interface SpawnProcess {
	launcher: Pick<Launcher, 'spawn'>;
	/** PATH, cwd and filesystem of the spawning process. */
	lookup: ProgramLookup;
	/** g_message on the process's stderr. */
	message(text: string): void;
	/** g_once state of the "not supported" message, one per process. */
	startupNotifyWarned?: boolean;
}

// xfce-spawn.c xfce_spawn_process with working_directory NULL, envp NULL
// and G_SPAWN_SEARCH_PATH. Throws an Error carrying the GError message.
export async function xfceSpawnProcess(process: SpawnProcess, argv: string[], startupNotify: boolean): Promise<number> {
	if (startupNotify) {
		// 'sn_display_new' crashes off X11, so libxfce4ui logs once and
		// spawns without startup notification
		if (!process.startupNotifyWarned) {
			process.message('startup notification not supported for wayland sessions');
			process.startupNotifyWarned = true;
		}
	}
	// the child environment is environ without $DESKTOP_STARTUP_ID
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.lookup.env)) if (key !== 'DESKTOP_STARTUP_ID') env[key] = value;
	// g_spawn_async reports a failed execvp (G_SPAWN_SEARCH_PATH) as ENOENT
	if (await gFindProgramInPath(process.lookup, argv[0]) === null)
		throw Error('Failed to execute child process \u201c' + argv[0] + '\u201d (No such file or directory)');
	try {
		return await process.launcher.spawn(argv, { cwd: process.lookup.cwd, env });
	} catch (error) {
		throw Error(error instanceof Error ? error.message : String(error));
	}
}

// xfce-spawn.c _xfce_spawn_command_line with in_terminal FALSE
export async function xfceSpawnCommandLine(process: SpawnProcess, commandLine: string, startupNotify: boolean): Promise<number> {
	return xfceSpawnProcess(process, gShellParseArgv(commandLine), startupNotify);
}
