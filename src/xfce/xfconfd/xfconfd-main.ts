// xfconf 4.21.2, xfconfd/main.c, with the GLib 2.86 pieces it relies on:
// GOption parsing of its three entries (glib/goption.c), the default log
// writer format (glib/gmessages.c) and the libxfce4util 4.21.0 resource
// directories (libxfce4util/xfce-resource.c).
// GPL-2.0-only, copyright 2007 Brian Tarricone; GLib and libxfce4util LGPL-2.0-or-later.
// The self-pipe signal handoff becomes a direct callback: both run the
// handler from the main loop, never inside the signal.
import { cleanup as cleanupBackends, perchannelXmlTypeId } from './xfconf-backend-factory';
import type { XfconfFileSystem } from './xfconf-backend-perchannel-xml';
import { createMainLoop, loadConfig, service, XfconfDaemon, type Log, type LogLevel } from './xfconf-daemon';
import { exportXfconfDaemon, type DBusPeer, type ReadBody, type XfconfdConnection } from './xfconf-dbus';
import { XfconfLifecycleManager } from './xfconf-lifecycle-manager';
import type { LockingUser } from './xfconf-locking-utils';

export const version = '4.21.2';
// XFCONF_DBUS_NAME_TEST, owned when XFCONF_RUN_IN_TEST_MODE is set.
export const testService = 'org.xfce.XfconfTest';
const encoder = new TextEncoder();
const SIGHUP = 1, SIGINT = 2, SIGQUIT = 3, SIGUSR1 = 10, SIGPIPE = 13, SIGTERM = 15;

export interface XfconfdProcess {
	readonly pid: number;
	readonly argv: readonly string[];
	readonly env: Readonly<Record<string, string>>;
	stdout(bytes: Uint8Array): Promise<void>;
	stderr(bytes: Uint8Array): Promise<void>;
	isatty?(fd: number): boolean;
	setSignalDisposition?(signal: number, disposition: 'default' | 'ignore' | 'catch'): Promise<void>;
	onSignal?(handler: (signal: number) => void): () => void;
}

export interface XfconfdServices {
	fs: XfconfFileSystem;
	connectDBus(): Promise<DBusPeer & { close(): void }>;
	readBody: ReadBody;
	user: LockingUser;
	machineId?: () => Promise<string>;
	saveDelay?: number;
	// The vibeOS session build wraps g_bus_own_name to print this line
	// (wasm/xfce/vibeos-session-wasm/xfconfd-ready.c). The session's own
	// boot instance has its readiness from the native port host instead.
	announceOwner?: boolean;
}

export interface XfconfdInstance {
	readonly daemon: XfconfDaemon;
	readonly connection: XfconfdConnection;
	// Resolves when g_main_loop_quit ran, before teardown.
	readonly stopping: Promise<void>;
	// Resolves with the exit status once the main loop quit and teardown ran.
	readonly exited: Promise<number>;
	// g_main_loop_quit from outside, as SIGTERM would do.
	quit(): void;
}

// GLib g_log_writer_format_fields for G_LOG_DOMAIN "xfconfd" (or another
// domain), with the leading newline of warning and critical messages.
export function glibLogLine(pid: number, domain: string, level: LogLevel, message: string, color: boolean, now = new Date(), program = 'xfconfd'): string {
	const pad = (n: number, width = 2) => String(n).padStart(width, '0');
	const time = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + '.' + pad(now.getMilliseconds(), 3);
	const levelColor = level === 'WARNING' ? '\x1b[1;33m' : '\x1b[1;35m';
	const reset = '\x1b[0m';
	return '\n(' + program + ':' + pid + '): ' + domain + '-' + (color ? levelColor + level + reset : level) + ' **: ' +
		(color ? '\x1b[34m' + time + reset : time) + ': ' + message + '\n';
}

export const helpText = 'Usage:\n  xfconfd [OPTION…]\n\nXfce configuration daemon\n\nHelp Options:\n' +
	'  -h, --help         Show help options\n\nApplication Options:\n' +
	'  -V, --version      Prints the xfconfd version.\n' +
	'  -b, --backends     Configuration backends to use.  The first backend specified is opened read/write; the others, read-only.\n' +
	'  --daemon           Fork into background after starting; only useful for testing purposes\n\n' +
	'Report bugs to http://bugs.xfce.org/\n\n';

export type ParsedOptions = { kind: 'help' } | { kind: 'error'; message: string } |
	{ kind: 'run'; printVersion: boolean; backends?: string[]; daemon: boolean };

// g_option_context_parse with help enabled and the main group entries
// version (-V, none), backends (-b, string array) and daemon (none).
export function parseOptions(argv: readonly string[]): ParsedOptions {
	let printVersion = false, daemon = false;
	let backends: string[] | undefined;
	let stop = false;
	for (let i = 1; i < argv.length; i++) {
		const current = argv[i];
		if (current[0] !== '-' || current.length < 2 || stop) continue;
		if (current[1] === '-') {
			const arg = current.slice(2);
			if (!arg) {
				stop = true;
				continue;
			}
			// print_help exits as soon as the option is seen.
			if (arg === 'help' || arg === 'help-all') return { kind: 'help' };
			// NO_ARG entries also match "name=value" and ignore the value.
			const match = (name: string) => arg === name || arg.startsWith(name + '=');
			if (match('version')) printVersion = true;
			else if (match('backends')) {
				let value: string;
				if (arg.length > 'backends'.length) value = arg.slice('backends='.length);
				else if (i < argv.length - 1) value = argv[++i];
				else return { kind: 'error', message: 'Missing argument for --backends' };
				(backends ??= []).push(value);
			} else if (match('daemon')) daemon = true;
			else return { kind: 'error', message: 'Unknown option ' + current };
			continue;
		}
		let next = i;
		let parsed = false;
		for (const letter of current.slice(1)) {
			if (letter === '?' || letter === 'h') return { kind: 'help' };
			parsed = false;
			if (letter === 'V') {
				printVersion = true;
				parsed = true;
			} else if (letter === 'b') {
				if (next > i) return { kind: 'error', message: 'Error parsing option -b' };
				if (i < argv.length - 1) {
					(backends ??= []).push(argv[i + 1]);
					next = i + 1;
				} else return { kind: 'error', message: 'Missing argument for -b' };
				parsed = true;
			}
			if (!parsed) break;
		}
		if (!parsed) return { kind: 'error', message: 'Unknown option ' + current };
		i = next;
	}
	return { kind: 'run', printVersion, backends, daemon };
}

// libxfce4util _res_init for XFCE_RESOURCE_CONFIG: XDG_CONFIG_HOME first,
// then XDG_CONFIG_DIRS and SYSCONFDIR/xdg, absolute entries only, trailing
// slashes removed, duplicates dropped. Unset variables use the defaults
// compiled for SYSCONFDIR /etc; a set but empty variable is used as is.
export interface ResourceDirs {
	cacheHome: string;
	dataHome: string;
	configHome: string;
	stateHome: string;
	configDirs: string[];
}
export function resourceDirs(env: Readonly<Record<string, string>>): ResourceDirs {
	const home = env.HOME ?? '';
	const get = (name: string, fallback: string) => env[name] ?? (fallback.startsWith('~') ? home + fallback.slice(1) : fallback);
	const trim = (path: string) => {
		const stripped = path.replace(/\/+$/, '');
		return stripped || (path ? '/' : path);
	};
	const configHome = get('XDG_CONFIG_HOME', '~/.config');
	const list = [configHome];
	for (const dir of [...get('XDG_CONFIG_DIRS', '/etc/xdg:/etc/xfce4:/etc/xdg').split(':'), '/etc/xdg']) if (dir.startsWith('/')) list.push(dir);
	const unique: string[] = [];
	for (const dir of list.map(trim)) if (!unique.includes(dir)) unique.push(dir);
	return {
		cacheHome: get('XDG_CACHE_HOME', '~/.cache'), dataHome: get('XDG_DATA_HOME', '~/.local/share'),
		configHome: trim(configHome), stateHome: get('XDG_STATE_HOME', '~/.local/state'),
		configDirs: unique.slice(1).filter(dir => dir !== trim(configHome)),
	};
}

// Starts xfconfd as main () does up to g_main_loop_run. A finished run
// (help, version, option or startup error) returns its exit status.
export async function startXfconfd(proc: XfconfdProcess, services: XfconfdServices): Promise<{ code: number } | XfconfdInstance> {
	const out = (text: string) => proc.stdout(encoder.encode(text));
	const err = (text: string) => proc.stderr(encoder.encode(text));
	let writes = Promise.resolve();
	const color = proc.isatty?.(2) ?? false;
	const logAs = (domain: string): Log => (level, message) => {
		const line = glibLogLine(proc.pid, domain, level, message, color);
		writes = writes.then(() => err(line)).catch(() => undefined);
	};
	const log = logAs('xfconfd');

	// sigaction for INT, HUP, TERM, QUIT and USR1; SIG_IGN for SIGPIPE.
	let signalled: 'quit' | undefined;
	let quitLoop: (() => void) | undefined;
	const handler = (signal: number) => {
		// SIGUSR1 is SIGNAL_RESTART, which upstream leaves unimplemented.
		if (signal === SIGUSR1) return;
		signalled = 'quit';
		quitLoop?.();
	};
	const offSignal = proc.onSignal?.(handler) ?? (() => {});
	if (proc.setSignalDisposition) {
		for (const signal of [SIGINT, SIGHUP, SIGTERM, SIGQUIT, SIGUSR1]) {
			try { await proc.setSignalDisposition(signal, proc.onSignal ? 'catch' : signal === SIGUSR1 ? 'ignore' : 'default'); }
			catch { if (signal === SIGUSR1) await proc.setSignalDisposition(SIGUSR1, 'ignore').catch(() => undefined); }
		}
		await proc.setSignalDisposition(SIGPIPE, 'ignore').catch(() => undefined);
	}
	const finish = async (code: number) => {
		offSignal();
		await writes;
		return { code };
	};

	const options = parseOptions(proc.argv);
	if (options.kind === 'help') {
		await out(helpText);
		return finish(0);
	}
	if (options.kind === 'error') {
		await err('Error parsing options: ' + options.message + '\n');
		return finish(1);
	}
	if (options.printVersion) {
		await out('Xfconfd ' + version + '\n');
		return finish(0);
	}
	const backendIds = options.backends ?? [perchannelXmlTypeId];

	const manager = new XfconfLifecycleManager();
	// xfconf_daemon_new_unique: g_bus_get_sync, then the backends.
	let peer: DBusPeer & { close(): void };
	try { peer = await services.connectDBus(); }
	catch (error) {
		log('CRITICAL', 'Xfconfd failed to start: ' + (error instanceof Error ? error.message : String(error)) + '\n');
		manager.dispose();
		return finish(1);
	}
	const loop = createMainLoop();
	const dirs = resourceDirs(proc.env);
	const libxfce4util = logAs('libxfce4util');
	const resources = async () => {
		for (const [name, dir] of [['XDG_CACHE_HOME', dirs.cacheHome], ['XDG_DATA_HOME', dirs.dataHome], ['XDG_CONFIG_HOME', dirs.configHome], ['XDG_STATE_HOME', dirs.stateHome]]) {
			try {
				if (!dir) throw new Error('empty');
				await services.fs.mkdir(dir, true);
			} catch { libxfce4util('WARNING', 'Invalid ' + name + ' directory `' + dir + '\', program may behave incorrectly.'); }
		}
	};
	let backends;
	try {
		backends = await loadConfig(backendIds, services.fs, {
			configHome: dirs.configHome, configDirs: dirs.configDirs, user: services.user, loop,
			saveDelay: services.saveDelay, onError: error => console.error(error),
		}, log, resources);
	} catch (error) {
		log('CRITICAL', 'Xfconfd failed to start: ' + (error instanceof Error ? error.message : String(error)) + '\n');
		peer.close();
		manager.dispose();
		cleanupBackends();
		return finish(1);
	}
	const daemon = new XfconfDaemon(backends, { loop, manager, log });
	// The object and interface stay org.xfce.Xfconf in test mode; only the bus name changes.
	const busName = proc.env.XFCONF_RUN_IN_TEST_MODE === undefined ? service : testService;
	const connection = exportXfconfDaemon(peer, services.readBody, daemon, services.machineId, busName);

	let quit!: () => void;
	const quitting = new Promise<void>(resolve => { quit = resolve; });
	quitLoop = quit;
	if (signalled) quit();
	manager.onShutdown(quit);
	manager.start();
	connection.onNameLost(() => {
		log('WARNING', 'Name ' + busName + ' lost on the message dbus, exiting.');
		quit();
	});
	if (options.daemon) {
		// fork () is not available to the process, as in the wasm build. main ()
		// returns before the main loop ever sends the name request.
		await err('Failed to fork()\n');
		await connection.close();
		peer.close();
		manager.dispose();
		return finish(1);
	}

	// g_main_loop_run: the pending g_bus_own_name request goes out.
	void connection.own().then(owned => {
		if (owned && services.announceOwner) writes = writes.then(() => out('vibeos-xfconfd: owns ' + busName + '\n')).catch(() => undefined);
	});
	const exited = (async () => {
		await quitting;
		// g_object_unref (xfconfd), g_object_unref (manager), factory cleanup.
		await connection.close();
		try { await daemon.dispose(); }
		finally {
			manager.dispose();
			cleanupBackends();
			peer.close();
		}
		return (await finish(0)).code;
	})();
	return { daemon, connection, stopping: quitting, exited, quit: () => quit() };
}
