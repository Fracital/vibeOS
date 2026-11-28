// xfce4-session-logout/main.c, f6e8535b, GPL-2.0-or-later.
// Copyright (c) 2004,2008 Brian Tarricone, 2004 Benedikt Meurer.
import type { CommandIO } from './cli.ts';
import { encode } from './cli.ts';
import { applyGdkDebug, gdkDebugFlags, gdkOpenDisplayNotes } from './gdk-debug.ts';
import type { Bus } from '../../vgtk/platform/types';
export const sessionDestination = 'org.xfce.SessionManager';
export const sessionPath = '/org/xfce/SessionManager';
export const sessionInterface = 'org.xfce.Session.Manager';
const entries = [
	['logout','l','Log out without displaying the logout dialog'],
	['halt','h','Halt without displaying the logout dialog'],
	['reboot','r','Reboot without displaying the logout dialog'],
	['suspend','s','Suspend without displaying the logout dialog'],
	['hibernate','i','Hibernate without displaying the logout dialog'],
	['hybrid-sleep','b','Hybrid Sleep without displaying the logout dialog'],
	['switch-user','u','Switch user without displaying the logout dialog'],
	['fast','f',"Log out quickly; don't save the session"],
	['version','V','Print version information and exit'],
] as const;
const version = 'xfce4-session 4.21.2-dev-0a38247 (Xfce 4.21)\n\nCopyright (c) 2004-2026\n\tThe Xfce development team. All rights reserved.\n\nWritten by Benedikt Meurer <benny@xfce.org>\nand Brian Tarricone <kelnos@xfce.org>.\n\nPlease report bugs to <https://gitlab.xfce.org/xfce/xfce4-session/-/issues>.\n';
export function gtkOptionHelp(program: string, topic: string, options:readonly (readonly [string,string,string])[]=entries): string {
	const line = (option: string, description: string) => '  ' + option.padEnd(25) + description + '\n';
	let result = 'Usage:\n  ' + program.split('/').at(-1) + ' [OPTION\u2026]\n\n';
	if (topic !== 'help-gtk') result += 'Help Options:\n' +
		line('-?, --help','Show help options') + line('--help-all','Show all help options') + line('--help-gtk','Show GTK+ Options') + '\n';
	// The wasm GTK is built with the debug option group (G_ENABLE_DEBUG).
	if (topic !== 'help') result += 'GTK+ Options\n' + line('--class=CLASS','Program class as used by the window manager') +
		line('--name=NAME','Program name as used by the window manager') +
		(topic === 'help-gtk' ? line('--display=DISPLAY','X display to use') : '') +
		line('--gdk-debug=FLAGS','GDK debugging flags to set') + line('--gdk-no-debug=FLAGS','GDK debugging flags to unset') +
		line('--gtk-module=MODULES','Load additional GTK+ modules') + line('--g-fatal-warnings','Make all warnings fatal') +
		line('--gtk-debug=FLAGS','GTK+ debugging flags to set') + line('--gtk-no-debug=FLAGS','GTK+ debugging flags to unset') + '\n';
	if (topic !== 'help-gtk') result += 'Application Options:\n' + options.map(([long, short, desc]) => line(short ? '-' + short + ', --' + long : '--' + long, desc)).join('') +
		line('--display=DISPLAY','X display to use') + '\n';
	return result;
}
export interface LogoutCommandServices {
	bus: Pick<Bus, 'call'>;
	notifyError?(message: string, detail: string): Promise<void>;
}
export async function runLogoutCommand(io: CommandIO, services: LogoutCommandServices): Promise<number> {
	const flags = new Set<string>();
	const argv = io.argv;
	const stderr = (text: string) => io.stderr(encode(text));
	// gdk_pre_parse reads $GDK_DEBUG before option parsing
	let debug = gdkDebugFlags(io.env, [], stderr).flags, parsed = true;
	let display = false;
	const debugOption = (name: string, value: string | undefined): boolean => {
		if (value === undefined) return false;
		const next = applyGdkDebug(debug, name, value, stderr);
		if (!next) return false;
		debug = next;
		return true;
	};
	// gtk_init_with_args() consumes known GOption/GTK options. Upstream
	// passes NULL for GError, so an invalid option is not itself fatal; the
	// parse stops there and no display is opened.
	for (let i = 1; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--') break;
		if (['--help','-?','--help-all','--help-gtk'].includes(arg)) {
			io.stdout(encode(gtkOptionHelp(argv[0], arg === '-?' ? 'help' : arg.slice(2))));
			return 0;
		}
		if (arg.startsWith('--')) {
			const name = arg.slice(2);
			if (entries.some(e => e[0] === name)) flags.add(name);
			else if (['display','class','name','gtk-module','gdk-debug','gdk-no-debug','gtk-debug','gtk-no-debug'].includes(name)) {
				if (i + 1 === argv.length) { parsed = false; break; }
				if ((name === 'gdk-debug' || name === 'gdk-no-debug') && !debugOption(name, argv[i + 1])) { parsed = false; break; }
				if (name === 'display') display = true;
				i++;
			}
			else if (name.startsWith('display=')) display = true;
			else if (/^gdk-(no-)?debug=/.test(name)) {
				const eq = name.indexOf('=');
				if (!debugOption(name.slice(0, eq), name.slice(eq + 1))) { parsed = false; break; }
			}
			else if (!/^(display|class|name|gtk-module|gtk-debug|gtk-no-debug)=/.test(name) && name !== 'g-fatal-warnings') { parsed = false; break; }
		} else if (arg.startsWith('-') && arg.length > 1) {
			let valid = true;
			for (const letter of arg.slice(1)) {
				const entry = entries.find(e => e[1] === letter);
				if (!entry) { valid = false; break; }
				flags.add(entry[0]);
			}
			if (!valid) { parsed = false; break; }
		}
	}
	// gdk_display_open: GDK_NOTE (MISC) before the backend it tries
	if (parsed && debug.has('misc')) stderr(gdkOpenDisplayNotes(display || io.env.BROADWAY_DISPLAY !== undefined));
	if (flags.has('version')) { io.stdout(encode(version)); return 0; }
	const allowSave = !flags.has('fast');
	let member = 'Logout', signature = 'bb', args: unknown[] = [!flags.has('logout'), allowSave];
	for (const [flag, method] of [['halt','Shutdown'],['reboot','Restart'],['suspend','Suspend'],['hibernate','Hibernate'],['hybrid-sleep','HybridSleep'],['switch-user','SwitchUser']]) {
		if (!flags.has(flag)) continue;
		member = method;
		signature = flag === 'halt' || flag === 'reboot' ? 'b' : '';
		args = signature ? [allowSave] : [];
		break;
	}
	try {
		if (io.signal?.aborted) return 1;
		await services.bus.call(sessionDestination, sessionPath, sessionInterface, member, signature, args);
		return 0;
	} catch (error) {
		const message = 'Received error while trying to log out';
		const detail = error instanceof Error ? error.message : String(error);
		if (services.notifyError) await services.notifyError(message, detail);
		else io.stderr(encode(message + ' (' + detail + ')\n'));
		return 1;
	}
}
