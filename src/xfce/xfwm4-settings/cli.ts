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
import { planGtkProgram, printTryHelpError, type GtkProgramSpec } from '../libxfce4ui/gtk-cli.ts';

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
	// xfce_dialog_show_help_uri's once-per-process startup g_message and a
	// g_critical from libxfce4ui, formatted like the other process output.
	log(level: 'critical' | 'message', domain: string, message: string): void;
	// g_get_prgname (): the application name the help question shows (equal
	// to applicationName, so the generic primary text is used).
	prgname: string;
}
export type SettingsWorkerFactory = (context: WorkerContext, dialog: DialogName, process: SettingsProcess) => Promise<WorkerProgram>;

// config.h of wasm/xfce/xfwm4-settings-wasm/meson.build
const packageName = 'xfwm4';
const packageString = 'xfwm4 4.20.0';

// The GOptionEntry tables of the three mains, passed to gtk_init_with_args
// with _(".") as parameter string and PACKAGE as translation domain.
// tweaks-settings.c has a lowercase -v and calls its socket the session
// manager's. Each main prints a GError as "%s: %s\nTry %s --help ..." with
// PACKAGE and PACKAGE_NAME on stdout.
const settingsSpec = (prgname: DialogName, socket: string, version: string): GtkProgramSpec => ({
	prgname,
	parameterString: '.',
	entries: [
		{long: 'socket-id', short: 's', arg: 'int', argDescription: 'SOCKET ID', description: socket},
		{long: 'version', short: version, arg: 'none', description: 'Version information'},
	],
	error: printTryHelpError(packageName),
});
export const programs: Readonly<Record<DialogName, GtkProgramSpec>> = {
	'xfwm4-settings': settingsSpec('xfwm4-settings', 'Settings manager socket', 'V'),
	'xfwm4-tweaks-settings': settingsSpec('xfwm4-tweaks-settings', 'Session manager socket', 'v'),
	'xfwm4-workspace-settings': settingsSpec('xfwm4-workspace-settings', 'Settings manager socket', 'V'),
};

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

export type ProgramPlan =
	| {kind: 'exit'; code: number; stdout: string; stderr: string}
	| {kind: 'gui'; stderr: string; version: boolean; socketId: number; prgname: string; fatalWarnings: boolean};

// gtk_init_with_args (&argc, &argv, _("."), entries, PACKAGE, &error) and
// the GError branch of each main. `display` is whether the session can show
// the process a window: without one gdk_display_open_default fails with
// "Cannot open display: " and no display name.
export function planXfwm4Program(argv: readonly string[], env: Readonly<Record<string, string | undefined>>, spec: GtkProgramSpec,
	display: boolean, now?: () => Date): ProgramPlan {
	const plan = planGtkProgram(argv, env, spec, now);
	if (plan.kind === 'exit') return plan;
	if (!display) {
		const printed = spec.error!('Cannot open display: ');
		return {kind: 'exit', code: printed.code ?? 1, stdout: printed.stdout, stderr: plan.stderr + printed.stderr};
	}
	const socketId = plan.values['socket-id'];
	return {kind: 'gui', stderr: plan.stderr, version: plan.values.version === true,
		socketId: typeof socketId === 'number' ? socketId : 0, prgname: plan.prgname, fatalWarnings: plan.gtk.fatalWarnings};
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
	const plan = planXfwm4Program(io.argv, io.env, programs[dialog], view !== undefined);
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
	const [chromeResolved, useHeader] = await Promise.all([
		Promise.all(chromeIcons.map(async name => {
			try {
				const icon = await services.icons.lookup(name, 16, 1, { gicon: true });
				return icon?.url ? [name, icon.url] as const : undefined;
			} catch { return undefined; /* the button keeps its label only */ }
		})),
		dialogsUseHeader(services),
	]);
	for (const entry of chromeResolved) if (entry) icons[entry[0]] = entry[1];
	let finish!: (result: NativeCliResult) => void;
	const done = new Promise<NativeCliResult>(resolve => { finish = resolve; });
	const off = io.onSignal(signal => { if (terminating.has(signal)) finish({signal}); });
	const aborted = () => finish({code: 0});
	io.signal.addEventListener('abort', aborted, {once: true});
	const warn = (domain: string, message: string) => {
		log('WARNING', domain, message);
		if (plan.fatalWarnings) finish({signal: sigtrap});
	};
	// HelpHost.log: the startup notification g_message and a libxfce4ui
	// g_critical, mapped onto the same gLog formatter as warn.
	const helpLog = (level: 'critical' | 'message', domain: string, message: string) =>
		write(2, gLog(level === 'critical' ? 'CRITICAL' : 'Message', domain, plan.prgname, io.pid, message, io.isatty(2)));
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
		ready = createWorker({id: 'cli:' + io.pid, services, send: (type, payload) => view.send(type, payload)}, dialog, {warn, log: helpLog, prgname: plan.prgname});
		ready.catch(() => {});
		const extra = dialogIcons[dialog];
		const extraTask = extra?.length
			? Promise.all(extra.map(async ({name, size}) => {
				try {
					const icon = await services.icons.lookup(name, size, 1, { gicon: true });
					return icon?.url ? [name, icon.url] as const : undefined;
				} catch { return undefined; /* the image stays empty */ }
			}))
			: Promise.resolve(undefined);
		const [resolvedWorker, extraResolved] = await Promise.all([ready, extraTask]);
		worker = resolvedWorker;
		if (extraResolved) {
			const urls: Record<string, string> = {};
			for (const entry of extraResolved) if (entry) urls[entry[0]] = entry[1];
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
