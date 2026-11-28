// xfwm4 4.20.0 settings-dialogs: main of xfwm4-settings.c, tweaks-settings.c
// and workspace-settings.c, with wasm/xfce/patches/xfwm4-4.20.0-broadway.patch,
// and the option handling they inherit from gtk_init_with_args (GTK 3.24
// gtkmain.c, gdk.c gdk_args, GLib goption.c). GPL-2.0-or-later.
// Every launch of the three programs is a kernel process, as the wasm
// program is: the window is that process's view, options print to its
// stdout and stderr, and closing the window or a signal decides its wait
// status. Skipped: the X11 window manager check, GtkPlug,
// gdk_x11_set_sm_client_id and gdk_notify_startup_complete (no
// GDK_WINDOWING_X11), and the GTK_MODULES loading messages of gtkmodules.c.
import type { NativeCliInvocation, NativeCliResult, NativeCliViewHost } from '../../vgtk/platform/cli.ts';
import type { PlatformServices } from '../../vgtk/platform/index.ts';
import type { ProgramMessage, WorkerContext, WorkerProgram } from '../../vgtk/shell.ts';

// Glade toplevel properties (title, icon_name, default_height) and the
// xfce_dialog_show_help page of each response handler.
export const dialogs = {
	'xfwm4-settings': {title: 'Window Manager', help: 'preferences', iconName: 'org.xfce.xfwm4'},
	'xfwm4-tweaks-settings': {title: 'Window Manager Tweaks', help: 'wmtweaks', iconName: 'org.xfce.xfwm4-tweaks', height: 480},
	'xfwm4-workspace-settings': {title: 'Workspaces', help: 'workspaces', iconName: 'org.xfce.workspaces'},
} as const;
export type DialogName = keyof typeof dialogs;

export function dialogName(argv: readonly string[]): DialogName {
	const name = argv[0]?.split('/').pop();
	if (!name || !Object.hasOwn(dialogs, name)) throw Error('Unknown xfwm4 settings executable: ' + name);
	return name as DialogName;
}

// What the process learned before showing its dialog: the icon URLs of
// the Glade button images and gtk-dialogs-use-header (xsettings
// /Gtk/DialogsUseHeader), which XfceTitledDialog reads at construction.
export interface DialogChrome {
	title: string;
	useHeader?: boolean;
	icons?: Readonly<Record<string, string>>;
}
export const chromeIcons = ['help-browser-symbolic', 'window-close-symbolic'] as const;

// The process's stderr for GLib warnings (log domain, message); '' is no
// domain.
export interface SettingsProcess {
	warn(domain: string, message: string): void;
}
export type SettingsWorkerFactory = (context: WorkerContext, dialog: DialogName, process: SettingsProcess) => Promise<WorkerProgram>;

// config.h of wasm/xfce/xfwm4-settings-wasm/meson.build
const packageName = 'xfwm4';
const packageString = 'xfwm4 4.20.0';

interface OptionEntry {
	long: string;
	short?: string;
	arg: 'none' | 'int' | 'string';
	argDescription?: string;
	description: string;
	// G_OPTION_FLAG_IN_MAIN of an entry of the GTK group: listed under
	// Application Options
	inMain?: boolean;
}
// parameterString: the gtk_init_with_args parameter string, _(".") in all three.
export interface ProgramSpec { prgname: string; parameterString?: string; entries: readonly OptionEntry[] }

// The GOptionEntry tables of the three mains: tweaks has a lowercase -v
// and calls its socket the session manager's.
const settingsEntries = (socket: string, version: string): OptionEntry[] => [
	{long: 'socket-id', short: 's', arg: 'int', argDescription: 'SOCKET ID', description: socket},
	{long: 'version', short: version, arg: 'none', description: 'Version information'},
];
export const programs: Readonly<Record<DialogName, ProgramSpec>> = {
	'xfwm4-settings': {prgname: 'xfwm4-settings', parameterString: '.', entries: settingsEntries('Settings manager socket', 'V')},
	'xfwm4-tweaks-settings': {prgname: 'xfwm4-tweaks-settings', parameterString: '.', entries: settingsEntries('Session manager socket', 'v')},
	'xfwm4-workspace-settings': {prgname: 'xfwm4-workspace-settings', parameterString: '.', entries: settingsEntries('Settings manager socket', 'V')},
};

// gtk_get_option_group: gdk.c gdk_args, then gtkmain.c gtk_args. The group
// is named "gtk", so --gtk-<option> resolves against it as well.
const gtkEntries: readonly OptionEntry[] = [
	{long: 'class', arg: 'string', argDescription: 'CLASS', description: 'Program class as used by the window manager'},
	{long: 'name', arg: 'string', argDescription: 'NAME', description: 'Program name as used by the window manager'},
	{long: 'display', arg: 'string', argDescription: 'DISPLAY', description: 'X display to use', inMain: true},
	{long: 'gdk-debug', arg: 'string', argDescription: 'FLAGS', description: 'GDK debugging flags to set'},
	{long: 'gdk-no-debug', arg: 'string', argDescription: 'FLAGS', description: 'GDK debugging flags to unset'},
	{long: 'gtk-module', arg: 'string', argDescription: 'MODULES', description: 'Load additional GTK+ modules'},
	{long: 'g-fatal-warnings', arg: 'none', description: 'Make all warnings fatal'},
	{long: 'gtk-debug', arg: 'string', argDescription: 'FLAGS', description: 'GTK+ debugging flags to set'},
	{long: 'gtk-no-debug', arg: 'string', argDescription: 'FLAGS', description: 'GTK+ debugging flags to unset'},
];
const ellipsis = '\u2026';
const quote = (text: string) => '\u201c' + text + '\u201d';

// STUB for S2: gtkProgramHelp stands in for the help text of
// planGtkProgram (src/xfce/libxfce4ui/gtk-cli.ts). It follows goption.c
// g_option_context_get_help: usage with the "." parameter string, column
// width from the longest entry, the GTK+ group and IN_MAIN entries.
export function gtkProgramHelp(spec: ProgramSpec, kind: 'main' | 'all' | 'gtk', prgname = spec.prgname): string {
	const entryWidth = (entry: OptionEntry) => entry.long.length + (entry.short ? 4 : 0) +
		(entry.arg !== 'none' && entry.argDescription ? 1 + entry.argDescription.length : 0);
	let maxLength = '-?, --help'.length;
	for (const entry of spec.entries) maxLength = Math.max(maxLength, entryWidth(entry));
	maxLength = Math.max(maxLength, '--help-'.length + 'gtk'.length);
	for (const entry of gtkEntries) maxLength = Math.max(maxLength, entryWidth(entry));
	maxLength += 4;
	const line = (entry: OptionEntry) => {
		let text = entry.short ? '  -' + entry.short + ', --' + entry.long : '  --' + entry.long;
		if (entry.argDescription) text += '=' + entry.argDescription;
		return text + ' '.repeat(Math.max(0, maxLength + 4 - text.length)) + ' ' + entry.description + '\n';
	};
	let text = 'Usage:\n  ' + prgname + ' [OPTION' + ellipsis + ']' + (spec.parameterString ? ' ' + spec.parameterString : '') + '\n\n';
	if (kind !== 'gtk') {
		text += 'Help Options:\n  -h, --' + 'help'.padEnd(maxLength - 4) + ' Show help options\n' +
			'  --' + 'help-all'.padEnd(maxLength) + ' Show all help options\n' +
			'  --help-' + 'gtk'.padEnd(maxLength - 5) + ' Show GTK+ Options\n\n';
	}
	if (kind === 'gtk') return text + 'GTK+ Options\n' + gtkEntries.map(line).join('') + '\n';
	if (kind === 'all') text += 'GTK+ Options\n' + gtkEntries.filter(entry => !entry.inMain).map(line).join('') + '\n';
	return text + 'Application Options:\n' + spec.entries.map(line).join('') +
		gtkEntries.filter(entry => entry.inMain).map(line).join('') + '\n';
}

// gdk.c gdk_debug_keys and gtkmain.c gtk_debug_keys, in table order.
const gdkDebugKeys = ['events', 'misc', 'dnd', 'xim', 'nograbs', 'input', 'cursor', 'multihead', 'xinerama', 'draw', 'eventloop', 'frames', 'settings', 'opengl'];
const gtkDebugKeys = ['misc', 'plugsocket', 'text', 'tree', 'updates', 'keybindings', 'multihead', 'modules', 'geometry', 'icontheme', 'printing', 'builder', 'size-request', 'no-css-cache', 'baselines', 'pixel-cache', 'no-pixel-cache', 'interactive', 'touchscreen', 'actions', 'resize', 'layout'];

// glib-init.c g_parse_debug_string: '_' equals '-', ASCII case-insensitive.
function parseDebugString(value: string, keys: readonly string[], stderr: (text: string) => void): Set<string> {
	const fold = (text: string) => text.replace(/_/g, '-').replace(/[A-Z]/g, c => c.toLowerCase());
	const result = new Set<string>();
	if (value.toLowerCase() === 'help') {
		stderr('Supported debug values:' + keys.map(key => ' ' + key).join('') + ' all help\n');
		return result;
	}
	let invert = false;
	for (const token of value.split(/[:;, \t]/)) {
		if (fold(token) === 'all') invert = true;
		else for (const key of keys) if (fold(key) === fold(token)) result.add(key);
	}
	return invert ? new Set(keys.filter(key => !result.has(key))) : result;
}

// goption.c parse_int: strtol (arg, &end, 0) into a glong, which is 32
// bits on wasm32, so ERANGE and the gint range are the same test.
function parseInt32(optionName: string, arg: string): number {
	const match = /^[ \t\n\v\f\r]*([+-]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)/.exec(arg);
	if (!arg || !match || match[0].length !== arg.length) throw new OptionError('Cannot parse integer value ' + quote(arg) + ' for ' + optionName);
	const digits = match[2];
	const magnitude = /^0[xX]/.test(digits) ? parseInt(digits.slice(2), 16) : digits.length > 1 && digits[0] === '0' ? parseInt(digits, 8) : parseInt(digits, 10);
	const value = match[1] === '-' ? -magnitude : magnitude;
	if (value < -2147483648 || value > 2147483647) throw new OptionError('Integer value ' + quote(arg) + ' for ' + optionName + ' out of range');
	return value;
}

// gmessages.c g_log_writer_format_fields for the default handler, with the
// trailing newline of g_log_writer_standard_streams. The settings dialogs
// have no G_LOG_DOMAIN: '' prints "** " instead of a domain.
export function gLog(level: 'ERROR' | 'CRITICAL' | 'WARNING' | 'Message', domain: string, prgname: string, pid: number,
	message: string, color: boolean, now = new Date()): string {
	const colors = {ERROR: '\x1b[1;31m', CRITICAL: '\x1b[1;35m', WARNING: '\x1b[1;33m', Message: '\x1b[1;32m'};
	const alert = level !== 'Message';
	const pad = (n: number, width = 2) => String(n).padStart(width, '0');
	const time = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + '.' + pad(now.getMilliseconds(), 3);
	return (alert ? '\n' : '') + (domain ? '' : '** ') + (alert ? '(' + prgname + ':' + pid + '): ' : '') +
		(domain ? domain + '-' : '') + (color ? colors[level] : '') + level + (color ? '\x1b[0m' : '') + (alert ? ' **' : '') + ': ' +
		(color ? '\x1b[34m' : '') + time + (color ? '\x1b[0m' : '') + ': ' + message + '\n';
}

class OptionError extends Error {}

export type ProgramPlan =
	| {kind: 'exit'; code: number; stdout: string; stderr: string}
	| {kind: 'gui'; stderr: string; version: boolean; socketId: number; prgname: string; fatalWarnings: boolean};

// gtk_init_with_args (&argc, &argv, _("."), entries, PACKAGE, &error) and
// the GError branch of each main: "%s: %s\nTry %s --help ..." with
// PACKAGE and PACKAGE_NAME, exit 1. `display` is whether the session can
// show the process a window; the Broadway build opens only its own
// session display, never a named one.
export function planXfwm4Program(argv: readonly string[], spec: ProgramSpec, display: boolean, now: () => Date = () => new Date()): ProgramPlan {
	let stderr = '';
	const err = (text: string) => { stderr += text; };
	let version = false, socketId = 0, fatalWarnings = false;
	let displayName: string | undefined;
	let gdkDebug = new Set<string>();
	// g_option_context_parse sets the prgname from argv[0]; --name replaces it.
	let prgname = (argv[0] ?? '').substring((argv[0] ?? '').lastIndexOf('/') + 1) || spec.prgname;
	const apply = (entry: OptionEntry, optionName: string, value: string | undefined) => {
		switch (entry.long) {
		case 'version': version = true; break;
		case 'socket-id': socketId = parseInt32(optionName, value ?? ''); break;
		case 'g-fatal-warnings': fatalWarnings = true; break;
		case 'name': prgname = value ?? ''; break;
		case 'display': displayName = value; break;
		case 'gtk-debug': case 'gtk-no-debug': parseDebugString(value ?? '', gtkDebugKeys, err); break;
		case 'gdk-debug': case 'gdk-no-debug': {
			const flags = parseDebugString(value ?? '', gdkDebugKeys, err);
			if (!flags.size && value) throw new OptionError('Error parsing option --' + entry.long);
			if (entry.long === 'gdk-debug') gdkDebug = new Set([...gdkDebug, ...flags]);
			else for (const flag of flags) gdkDebug.delete(flag);
			break;
		}
		}
	};
	// goption.c parse_long_option over one group: the index of the last
	// argument consumed, or undefined when no entry matches.
	const parseLong = (group: readonly OptionEntry[], name: string, index: number): number | undefined => {
		for (const entry of group) {
			if (entry.arg === 'none' && name === entry.long) { apply(entry, '--' + entry.long, undefined); return index; }
			if (!name.startsWith(entry.long) || (name.length !== entry.long.length && name[entry.long.length] !== '=')) continue;
			if (name[entry.long.length] === '=') { apply(entry, '--' + entry.long, name.slice(entry.long.length + 1)); return index; }
			if (index < argv.length - 1) { apply(entry, '--' + entry.long, argv[index + 1]); return index + 1; }
			throw new OptionError('Missing argument for --' + entry.long);
		}
		return undefined;
	};
	const help = (kind: 'main' | 'all' | 'gtk'): ProgramPlan => ({kind: 'exit', code: 0, stdout: gtkProgramHelp(spec, kind, prgname), stderr});
	const all = [...spec.entries, ...gtkEntries];
	try {
		let stop = false;
		for (let i = 1; i < argv.length; i++) {
			const arg = argv[i];
			if (stop || arg[0] !== '-' || arg.length === 1) continue;
			if (arg[1] === '-') {
				const name = arg.slice(2);
				if (!name) { stop = true; continue; }
				if (name === 'help') return help('main');
				if (name === 'help-all') return help('all');
				if (name === 'help-gtk') return help('gtk');
				let next = parseLong(spec.entries, name, i) ?? parseLong(gtkEntries, name, i);
				const dash = name.indexOf('-');
				if (next === undefined && dash > 0 && 'gtk'.startsWith(name.slice(0, dash))) next = parseLong(gtkEntries, name.slice(dash + 1), i);
				if (next === undefined) throw new OptionError('Unknown option ' + arg);
				i = next;
				continue;
			}
			// goption.c parse_short_option: an argument is the next argv
			// element; a second option taking one in the same cluster fails.
			let parsed = false, next = i;
			for (const c of arg.slice(1)) {
				if (c === '?' || c === 'h') return help('main');
				const entry = all.find(e => e.short === c);
				parsed = Boolean(entry);
				if (!entry) break;
				if (entry.arg === 'none') { apply(entry, '-' + c, undefined); continue; }
				if (next > i) throw new OptionError('Error parsing option -' + c);
				if (i >= argv.length - 1) throw new OptionError('Missing argument for -' + c);
				next = i + 1;
				apply(entry, '-' + c, argv[next]);
			}
			if (!parsed) throw new OptionError('Unknown option ' + arg);
			i = next;
		}
		// gtkmain.c: after parsing, gdk_display_open_default; under
		// GDK_DEBUG=misc gdkdisplaymanager.c notes the backend it tries.
		if (gdkDebug.has('misc')) err(gLog('Message', 'Gdk', prgname, 0, 'Trying broadway backend', false, now()));
		if (displayName !== undefined || !display) throw new OptionError('Cannot open display: ' + (displayName ?? ''));
	} catch (error) {
		if (!(error instanceof OptionError)) throw error;
		return {kind: 'exit', code: 1, stdout: packageName + ': ' + error.message + '\nTry ' + packageName + ' --help to see a full list of available command line options.\n', stderr};
	}
	return {kind: 'gui', stderr, version, socketId, prgname, fatalWarnings};
}

// xfconf_init: g_bus_get_sync (G_BUS_TYPE_SESSION). An empty
// DBUS_SESSION_BUS_ADDRESS fails in g_dbus_address_get_stream_sync, as
// src/xfce/session/session-cli-adapter.ts has it. An absent one counts as
// the session bus the port's services already use.
export function xfconfInitError(env: Readonly<Record<string, string>>): string | undefined {
	return env.DBUS_SESSION_BUS_ADDRESS === '' ? 'The given address is empty' : undefined;
}

// gtk-dialogs-use-header from xsettings /Gtk/DialogsUseHeader, which the
// linked gtk-settings-module maps into GtkSettings.
async function dialogsUseHeader(services: PlatformServices): Promise<boolean> {
	try {
		const value = await services.xfconf.channel('xsettings').getProperty<unknown>('/Gtk/DialogsUseHeader');
		return value === true || (typeof value === 'number' && value !== 0);
	} catch { return false; }
}

// Signals whose default action terminates a GTK program that installs no
// handlers (signal(7)); stop, continue and ignore defaults are left alone.
const terminating = new Set([1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 24, 25, 26, 27, 29, 30, 31]);
// g_error and a fatal g_critical end in _g_log_abort: G_BREAKPOINT, which
// is raise (SIGTRAP) on wasm32 (gbacktrace.h).
const sigtrap = 5;

// xfwm4-settings.c, tweaks-settings.c and workspace-settings.c main
// Icons a dialog's view shows beyond the action buttons (the Keyboard tab
// buttons and drag icon of xfwm4-settings), sent as an 'icons' message of
// name to URL once the worker is up.
export type DialogIcons = Partial<Record<DialogName, readonly {name: string; size: number}[]>>;

export async function runSettingsProgram(io: NativeCliInvocation, services: PlatformServices, view: NativeCliViewHost | undefined,
	createWorker: SettingsWorkerFactory, dialogIcons: DialogIcons = {}): Promise<NativeCliResult> {
	const dialog = dialogName(io.argv);
	const encoder = new TextEncoder();
	let writes = Promise.resolve();
	const write = (fd: 1 | 2, text: string) => {
		if (!text) return;
		const bytes = encoder.encode(text);
		writes = writes.then(() => fd === 1 ? io.stdout(bytes) : io.stderr(bytes));
		void writes.catch(() => {});
	};
	const plan = planXfwm4Program(io.argv, programs[dialog], view !== undefined);
	write(2, plan.stderr);
	if (plan.kind === 'exit') {
		write(1, plan.stdout);
		await writes;
		return {code: plan.code};
	}
	if (plan.version) {
		write(1, packageString + '\n');
		await writes;
		return {code: 0};
	}
	const log = (level: 'ERROR' | 'CRITICAL' | 'WARNING', domain: string, message: string) =>
		write(2, gLog(level, domain, plan.prgname, io.pid, message, io.isatty(2)));
	const failure = xfconfInitError(io.env);
	if (failure !== undefined && dialog === 'xfwm4-settings') {
		log('ERROR', '', 'Failed to initialize xfconf. Reason: ' + failure);
		await writes;
		return {signal: sigtrap};
	}
	if (failure !== undefined && dialog === 'xfwm4-workspace-settings') {
		log('CRITICAL', '', 'Failed to contact xfconfd: ' + failure);
		await writes;
		// --g-fatal-warnings makes criticals fatal too (gtkmain.c)
		return plan.fatalWarnings ? {signal: sigtrap} : {code: 1};
	}
	// tweaks-settings.c ignores the result of xfconf_init (NULL).
	if (!view) throw Error('xfwm4 settings view unavailable');
	const icons: Record<string, string> = {};
	for (const name of chromeIcons) {
		try {
			const icon = await services.icons.lookup(name, 16, 1);
			if (icon?.url) icons[name] = icon.url;
		} catch { /* the button keeps its label only */ }
	}
	const useHeader = await dialogsUseHeader(services);
	let finish!: (result: NativeCliResult) => void;
	const done = new Promise<NativeCliResult>(resolve => { finish = resolve; });
	const off = io.onSignal(signal => { if (terminating.has(signal)) finish({signal}); });
	const aborted = () => finish({code: 0});
	io.signal.addEventListener('abort', aborted, {once: true});
	const warn = (domain: string, message: string) => {
		log('WARNING', domain, message);
		if (plan.fatalWarnings) finish({signal: sigtrap});
	};
	let ready: Promise<WorkerProgram> | undefined;
	let worker: WorkerProgram | undefined;
	try {
		const info = dialogs[dialog];
		// With a header bar XfceTitledDialog turns the dialog into a NORMAL
		// window centered on the active screen (xfce_titled_dialog_update_window),
		// and vibeos-gtk-frame.c gives a window with a custom titlebar a
		// vibeOS frame without its own.
		await view.open({title: info.title, iconName: info.iconName, ...('height' in info ? {height: info.height} : {}),
			...(useHeader ? {position: 'center' as const, decorated: false} : {})},
			async (message: ProgramMessage) => { if (ready) await (await ready).receive(message); },
			// Close, the WM close button, Escape and Ctrl+W all reach
			// gtk_main_quit: exit 0.
			() => finish({code: 0}));
		view.send('dialog', {dialog, chrome: {title: info.title, useHeader, icons}});
		ready = createWorker({id: 'cli:' + io.pid, services, send: (type, payload) => view.send(type, payload)}, dialog, {warn});
		ready.catch(() => {});
		worker = await ready;
		const extra = dialogIcons[dialog];
		if (extra?.length) {
			const urls: Record<string, string> = {};
			for (const {name, size} of extra) {
				try {
					const icon = await services.icons.lookup(name, size, 1);
					if (icon?.url) urls[name] = icon.url;
				} catch { /* the image stays empty */ }
			}
			view.send('icons', urls);
		}
		const result = await done;
		await writes;
		return result;
	} finally {
		off();
		io.signal.removeEventListener('abort', aborted);
		await worker?.dispose?.();
		await view.close();
	}
}

