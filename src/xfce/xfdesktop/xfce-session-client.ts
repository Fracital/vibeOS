// libxfce4session-client from xfce4-session f6e8535b: xfce-session-client.c
// (the XfceSessionClient base class) and xfce-session-client-dbus.c, the
// backend xfce_session_client_new_internal picks when neither ENABLE_X11 nor
// ENABLE_WAYLAND is set (the Broadway build), with the gdbus-codegen proxies
// for xfsm-manager-dbus.xml and xfsm-client-dbus.xml over gio/gdbusproxy.c.
// SPDX-License-Identifier: LGPL-2.0-or-later
// Copyright (c) 2009, 2026 Brian Tarricone, (C) 1999 Olivier Fourdan.
//
// Only one backend exists on Broadway, so the class vfuncs are direct calls
// to the D-Bus methods. Each C entry point is a synchronous D-Bus round
// trip; the platform bus is asynchronous, so every public setter or action
// returns a promise and runs as one task on a per-client queue. Bus signals
// run as tasks on the same queue, as GDBus queues them on the main context
// while a sync call blocks. A signal handler must not await a method of
// this client, or the queue waits on itself.
import { GObject, type SignalHandler } from '../../vgtk/object.ts';
import type { Bus, BusSignal, FileSystem, Unsubscribe, Variant } from '../../vgtk/platform/index.ts';
import { shellArgv } from '../session/guest-spawn.ts';
import { XfceResourceType, xfceResourceLookup, xfceResourceSaveLocation } from './common/xfce-resource.ts';
import { readXfceRc } from './file-icons/xfce-rc.ts';

const SM_ID_ARG = '--sm-client-id';
const DEFAULT_AUTO_RECONNECT_INTERVAL = 30 * 1000;
// g_timeout_add_once takes a guint, so an interval of -1 is G_MAXUINT ms;
// setTimeout caps at 2^31 - 1 ms and fires at once for negative delays.
const MAX_TIMEOUT = 2147483647;

// xfce-session-client-private.h, the XSMP property names and restart hints
const SmCloneCommand = 'CloneCommand';
const SmCurrentDirectory = 'CurrentDirectory';
const SmDiscardCommand = 'DiscardCommand';
const SmProcessID = 'ProcessID';
const SmProgram = 'Program';
const SmRestartCommand = 'RestartCommand';
const SmRestartStyleHint = 'RestartStyleHint';
const SmUserID = 'UserID';
const SmRestartIfRunning = 0;
const SmRestartImmediately = 2;
const SmRestartNever = 3;
const GsmPriority = '_GSM_Priority';
const GsmDesktopFile = '_GSM_DesktopFile';

// xfce-session-client-dbus.c XfsmEndSessionMode
const XFSM_END_SESSION_MODE_NORMAL = 1;

const SM_NAME = 'org.xfce.SessionManager';
const SM_PATH = '/org/xfce/SessionManager';
const MANAGER_INTERFACE = 'org.xfce.Session.Manager';
const CLIENT_INTERFACE = 'org.xfce.Session.Client';
const CLIENT2_INTERFACE = 'org.xfce.Session.Client2';
const DBUS = 'org.freedesktop.DBus';
const DBUS_PATH = '/org/freedesktop/DBus';
const DBUS_PROPERTIES = DBUS + '.Properties';
const DBUS_START_REPLY_SUCCESS = 1;
const DBUS_START_REPLY_ALREADY_RUNNING = 2;
const DBUS_ERROR_UNKNOWN_METHOD = DBUS + '.Error.UnknownMethod';
const XFSM_ERROR_GENERAL = 'org.xfce.SessionManager.Error.General';

// The signal signatures of the codegen interface info, which GDBusProxy
// checks before it emits a signal.
const MANAGER_SIGNALS: Readonly<Record<string, string>> = { StateChanged: 'uu', ClientRegistered: 'o', ShutdownCancelled: '' };
const CLIENT_SIGNALS: Readonly<Record<string, string>> = {
	StateChanged: 'uu', SmPropertyChanged: 'sv', SmPropertyDeleted: 's',
	QueryEndSession: 'u', EndSession: 'u', CancelEndSession: '', Stop: '',
};
const CLIENT2_SIGNALS: Readonly<Record<string, string>> = { RequestSaveState: '', Replaced: '' };

// Signals whose class closure uses g_signal_accumulator_true_handled.
const TRUE_HANDLED_SIGNALS = new Set(['quit-requested', 'replaced']);

export type XfceSessionClientRestartStyle = 'normal' | 'immediately';
export type XfceSessionClientShutdownHint = 'ask' | 'logout' | 'halt' | 'reboot';

// libxfce4session-client-enums.h XfceSessionClientPriority
export const XfceSessionClientPriority = {
	Highest: 0, Wm: 15, Core: 25, Desktop: 35, Default: 50, Lowest: 255,
} as const;

// xfce-session-client-private.h XfceSessionClientState
export const XfceSessionClientState = {
	Disconnected: 0, Registering: 1, Idle: 2, SavingPhase1: 3, WaitingForInteract: 4,
	Interacting: 5, WaitingForPhase2: 6, SavingPhase2: 7, Frozen: 8,
} as const;
export type XfceSessionClientState = typeof XfceSessionClientState[keyof typeof XfceSessionClientState];

const shutdownHintValues: Readonly<Record<XfceSessionClientShutdownHint, number>> = { ask: 0, logout: 1, halt: 2, reboot: 3 };

/** xfce_session_client_connect's gboolean and GError message. */
export interface XfceSessionClientConnectResult {
	ok: boolean;
	error?: string;
}

/** What the C library reads from the process and GLib. */
export interface XfceSessionClientServices {
	/** g_bus_get_sync (G_BUS_TYPE_SESSION) */
	bus: Bus;
	/** HOME, PWD, USER, XDG_* and the locale variables */
	env: Readonly<Record<string, string>>;
	/** set_desktop_file, get_state_file and the QueryEndSession app name */
	fs?: Pick<FileSystem, 'readFile' | 'stat' | 'mkdir'> & Partial<Pick<FileSystem, 'lstat' | 'rename' | 'writeFileAtomic' | 'unlink'>>;
	/** g_get_prgname */
	prgname?: string | null;
	/** g_get_user_name; defaults to USER, then LOGNAME */
	userName?: string;
	/** getpid */
	pid?: number;
	/** g_get_current_dir; defaults to PWD */
	cwd?: string;
	/** g_get_application_name and g_set_application_name */
	applicationName?: { get(): string | null; set(name: string): void };
	/** gtk_window_get_default_icon_name/_list and gtk_window_set_default_icon_name/_from_file */
	defaultIcon?: { has(): boolean; setName(name: string): void; setFromFile(path: string): void };
	/** exit (3), when Stop arrives and nothing handles "quit" */
	exit?(status: number): void;
	/** errors thrown by queued signal tasks */
	reportError?(error: unknown): void;
}

/** exit (0) from Stop with no "quit" handler and no services.exit. */
export class XfceSessionClientExit extends Error {
	constructor(readonly status: number) {
		super('XfceSessionClient called exit(' + status + ')');
		this.name = 'XfceSessionClientExit';
	}
}

/** One GOptionEntry of the "sm-client" group. */
export interface XfceSessionClientOptionEntry {
	longName: string;
	arg: 'string' | 'none';
	description: string;
	argDescription: string | null;
}

/** The GOptionGroup xfce_session_client_get_option_group returns. */
export interface XfceSessionClientOptionGroup {
	name: string;
	description: string;
	helpDescription: string;
	entries: readonly XfceSessionClientOptionEntry[];
	/** g_option_context_parse for this group: stores the values and returns argv without them. */
	parse(argv: readonly string[]): string[];
}

interface StartupOptions {
	argc: number;
	argv: string[] | null;
	clientId: string | null;
	smDisable: boolean;
}

interface ConstructProperties {
	restartStyle?: XfceSessionClientRestartStyle;
	priority?: number;
	clientId?: string | null;
	currentDirectory?: string | null;
	restartCommand?: readonly string[] | null;
	cloneCommand?: readonly string[] | null;
}

// xfce-session-client.c startup_options and session_client_singleton are
// process globals. Every JS port process runs in the one module instance of
// the port worker (src/vgtk/platform/worker.ts), so they are kept per
// process (getpid): with one module-level copy, Thunar --daemon and
// xfdesktop got the same client, and the second process its ID and
// restart command.
interface ProcessGlobals { startupOptions: StartupOptions; singleton: XfceSessionClient | null }
const processGlobals = new Map<number, ProcessGlobals>();
function processGlobalsFor(pid: number | undefined): ProcessGlobals {
	const key = pid ?? 0;
	let globals = processGlobals.get(key);
	if (!globals) {
		globals = { startupOptions: { argc: 0, argv: null, clientId: null, smDisable: false }, singleton: null };
		processGlobals.set(key, globals);
	}
	return globals;
}

// g_dbus_error_get_remote_error
function dbusErrorName(error: unknown): string | null {
	if (!(error instanceof Error)) return null;
	const name = (error as Error & { dbusName?: unknown }).dbusName;
	const candidate = typeof name === 'string' ? name : error.name;
	return /^[\w]+(?:\.[\w]+)+$/.test(candidate) ? candidate : null;
}

// gio/gdbuserror.c g_dbus_error_new_for_dbus_error: a remote error's
// message reads "GDBus.Error:<name>: <message>".
function gErrorMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	const name = dbusErrorName(error);
	return name === null ? message : 'GDBus.Error:' + name + ': ' + message;
}

// gdbus-codegen *_proxy_new_sync returns NULL with this error set.
class ProxyInitError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ProxyInitError';
	}
}

// xfce-fileutils.c xfce_get_homedir and g_get_home_dir: HOME first
function homeDir(env: Readonly<Record<string, string>>): string {
	return env.HOME || '/';
}

// XfceRc and GKeyFile take the LC_MESSAGES locale.
function messagesLocale(env: Readonly<Record<string, string>>): string {
	return env.LC_ALL || env.LC_MESSAGES || env.LANG || 'C';
}

function strvEqual(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((value, i) => value === b[i]);
}

// gdbus-codegen xfsm_dbus_{manager,client,client2}_proxy_new_sync: a
// GDBusProxy (gio/gdbusproxy.c, GLib 2.86) on the session bus for the
// well-known name, with G_DBUS_PROXY_FLAGS_NONE. The PropertiesChanged
// subscription is left out: these interfaces declare no properties.
class XfsmDbusProxy {
	nameOwner: string | null = null;
	/** the codegen g-signal handler, set by whoever connects the proxy signals */
	gSignal: ((member: string, args: unknown[]) => void | Promise<void>) | null = null;
	/** notify::g-name-owner */
	notifyNameOwner: ((proxy: XfsmDbusProxy) => void) | null = null;
	private initialized = false;
	private disposed = false;
	private readonly subscriptions: Unsubscribe[] = [];
	private getAllGeneration = 0;

	constructor(
		private readonly connection: Bus,
		readonly name: string,
		readonly objectPath: string,
		readonly interfaceName: string,
		private readonly signalSignatures: Readonly<Record<string, string>>,
		private readonly defer: (task: () => void | Promise<void>) => void,
	) {}

	// GDBus runs subscription callbacks on the subscriber's main context and
	// drops those whose subscription is gone by the time they would run.
	private deliver(task: () => void | Promise<void>): void {
		this.defer(() => this.disposed ? undefined : task());
	}

	// gdbusproxy.c async_initable_init_first
	private initFirst(): void {
		this.subscriptions.push(this.connection.subscribe(
			{ sender: this.name, path: this.objectPath, interfaceName: this.interfaceName },
			signal => this.deliver(() => this.onSignalReceived(signal))));
		// the Bus match has no arg0 key, so the name is compared on delivery
		this.subscriptions.push(this.connection.subscribe(
			{ sender: DBUS, path: DBUS_PATH, interfaceName: DBUS, member: 'NameOwnerChanged' },
			signal => { if (signal.args[0] === this.name) this.deliver(() => this.onNameOwnerChanged(signal.args)); }));
	}

	// gdbusproxy.c on_signal_received
	private onSignalReceived(signal: BusSignal): void | Promise<void> {
		if (!this.initialized) return;
		if (this.nameOwner !== null && signal.sender !== this.nameOwner) return;
		const member = signal.member ?? '';
		// the expected interface info drops a signal whose arguments do not
		// match, and the codegen handler ignores members it does not declare
		if (!Object.hasOwn(this.signalSignatures, member) || this.signalSignatures[member] !== signal.signature) return;
		return this.gSignal?.(member, signal.args);
	}

	// gdbusproxy.c on_name_owner_changed
	private onNameOwnerChanged(parameters: unknown[]): void {
		// cancels a GetAll still loading for an earlier owner
		const generation = ++this.getAllGeneration;
		const newOwner = String(parameters[2] ?? '');
		if (newOwner.length === 0) {
			this.nameOwner = null;
			this.notifyNameOwner?.(this);
			return;
		}
		// ignore duplicates, which happen when activating the service
		if (newOwner === this.nameOwner) return;
		this.nameOwner = newOwner;
		// on_name_owner_changed_get_all_cb notifies unless cancelled
		const done = () => this.deliver(() => { if (generation === this.getAllGeneration) this.notifyNameOwner?.(this); });
		this.connection.call(newOwner, this.objectPath, DBUS_PROPERTIES, 'GetAll', 's', [this.interfaceName]).then(done, done);
	}

	// gdbusproxy.c async_init_data_set_name_owner
	private async setNameOwner(nameOwner: string | null): Promise<void> {
		if (nameOwner !== null) this.nameOwner = nameOwner;
		// an unowned well-known name loads no properties
		if (nameOwner === null) return;
		// async_init_get_all_cb ignores every GetAll error
		try { await this.connection.call(nameOwner, this.objectPath, DBUS_PROPERTIES, 'GetAll', 's', [this.interfaceName]); }
		catch { /* the object may have no properties or deny them */ }
	}

	// gdbusproxy.c async_init_call_get_name_owner and async_init_get_name_owner_cb
	private async callGetNameOwner(): Promise<void> {
		let result: unknown[];
		try {
			result = await this.connection.call(DBUS, DBUS_PATH, DBUS, 'GetNameOwner', 's', [this.name]);
		} catch (error) {
			if (dbusErrorName(error) === DBUS + '.Error.NameHasNoOwner') return this.setNameOwner(null);
			throw new ProxyInitError(gErrorMessage(error));
		}
		// a reply that is not (s) cannot come from dbus-daemon; take it as no owner
		if (result.length !== 1 || typeof result[0] !== 'string') return this.setNameOwner(null);
		return this.setNameOwner(result[0]);
	}

	// gdbusproxy.c async_init_call_start_service_by_name and
	// async_init_start_service_by_name_cb
	private async callStartServiceByName(): Promise<void> {
		let result: unknown[] | undefined;
		try {
			result = await this.connection.call(DBUS, DBUS_PATH, DBUS, 'StartServiceByName', 'su', [this.name, 0]);
		} catch (error) {
			// ServiceUnknown and a masked systemd unit mean an owner may still
			// appear, so GLib goes on to GetNameOwner
			const remoteError = dbusErrorName(error);
			if (remoteError !== DBUS + '.Error.ServiceUnknown' && remoteError !== 'org.freedesktop.systemd1.Masked') {
				throw new ProxyInitError('Error calling StartServiceByName for ' + this.name + ': ' + gErrorMessage(error));
			}
		}
		if (result !== undefined && result.length === 1 && typeof result[0] === 'number') {
			const startServiceResult = result[0];
			if (startServiceResult !== DBUS_START_REPLY_SUCCESS && startServiceResult !== DBUS_START_REPLY_ALREADY_RUNNING) {
				throw new ProxyInitError('Unexpected reply ' + startServiceResult + ' from StartServiceByName("' + this.name + '") method');
			}
		}
		return this.callGetNameOwner();
	}

	// gdbusproxy.c initable_init: init_first, then init_second, which starts
	// the service for a well-known name without DO_NOT_AUTO_START
	async init(): Promise<void> {
		this.initFirst();
		try { await this.callStartServiceByName(); }
		catch (error) {
			this.dispose();
			throw error;
		}
		this.initialized = true;
	}

	// gdbusproxy.c get_destination_for_call and g_dbus_proxy_call_internal
	call(method: string, signature: string, args: unknown[]): Promise<unknown[]> {
		return this.connection.call(this.nameOwner ?? this.name, this.objectPath, this.interfaceName, method, signature, args);
	}

	// g_dbus_proxy_finalize unsubscribes its signal subscriptions
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.getAllGeneration++;
		for (const unsubscribe of this.subscriptions.splice(0)) unsubscribe();
	}
}

// xfce-session-client.c command_peek_client_id: the number of vector
// entries the session ID argument at command[i] occupies and the ID it
// carries (null if the argument has no value). Both the
// "--sm-client-id=ID" and "--sm-client-id ID" forms are accepted.
function commandPeekClientId(command: readonly string[], i: number): { nArgs: number; clientId: string | null } {
	if (command[i].startsWith(SM_ID_ARG + '=')) return { nArgs: 1, clientId: command[i].slice(SM_ID_ARG.length + 1) };
	if (command[i] === SM_ID_ARG) return { nArgs: i + 1 < command.length ? 2 : 1, clientId: command[i + 1] ?? null };
	return { nArgs: 0, clientId: null };
}

// xfce-session-client.c command_with_client_id: the session manager hands
// the ID back in the restart command and must not find one in the clone
// command, which starts an unrelated instance.
function commandWithClientId(command: readonly string[], clientId: string | null): string[] {
	const newCommand: string[] = [];
	for (let i = 0; i < command.length; ++i) {
		const { nArgs } = commandPeekClientId(command, i);
		if (nArgs > 0) i += nArgs - 1;
		else newCommand.push(command[i]);
	}
	if (clientId !== null) newCommand.push(SM_ID_ARG, clientId);
	return newCommand;
}

// xfce-session-client.c xfce_session_client_parse_argv. ENABLE_X11 is
// absent, so no --display argument is skipped or added.
function xfceSessionClientParseArgv(startupOptions: StartupOptions, argc: number, argv: readonly string[] | null, cwd: string, wantClientId: boolean): { clientId: string | null; restartCommand: string[] | null; cloneCommand: string[] | null } {
	const result = { clientId: null as string | null, restartCommand: null as string[] | null, cloneCommand: null as string[] | null };
	if (argc === 0 || argv === null) return result;
	const args = argv.slice(0, argc);

	let argv0: string | null = null;
	if (argc > 0 && !args[0].startsWith('/') && args[0].includes('/')) {
		// The command binary is a relative path (and not a bare name that
		// could be resolved through PATH), so the SM could not launch it
		// without the current working directory.
		argv0 = cwd + '/' + args[0];
	}

	const cloneBuilder: string[] = [];
	for (let i = 0; i < argc; ++i) {
		if (i === 0 && argv0 !== null) {
			cloneBuilder.push(argv0);
		} else {
			const { nArgs, clientId } = commandPeekClientId(args, i);
			if (nArgs > 0) {
				if (clientId !== null && wantClientId) result.clientId = clientId;
				i += nArgs - 1;
			} else {
				if (args[i] === '--sm-client-disable') startupOptions.smDisable = true;
				cloneBuilder.push(args[i]);
			}
		}
	}

	const restartBuilder: string[] = [];
	for (let i = 0; i < argc; ++i) restartBuilder.push(i === 0 && argv0 !== null ? argv0 : args[i]);

	result.restartCommand = restartBuilder;
	result.cloneCommand = cloneBuilder;
	console.debug('setting restart and clone commands (' + (restartBuilder[0] ?? '(null)') + ', ' + (cloneBuilder[0] ?? '(null)') + ')');
	return result;
}

// xfce-session-client.c xfce_session_client_get_option_group. The group's
// translation domain has no catalogs in the port.
// pid: the calling process, which must match XfceSessionClientServices.pid.
export function xfceSessionClientGetOptionGroup(argv: readonly string[] | null, pid?: number): XfceSessionClientOptionGroup {
	const startupOptions = processGlobalsFor(pid).startupOptions;
	startupOptions.argc = argv?.length ?? 0;
	startupOptions.argv = argv ? [...argv] : null;
	return {
		name: 'sm-client',
		description: 'Session management options',
		helpDescription: 'Show session management options',
		entries: [
			{ longName: 'sm-client-id', arg: 'string', description: 'Session management client ID', argDescription: 'ID' },
			{ longName: 'sm-client-disable', arg: 'none', description: 'Disable session management', argDescription: null },
		],
		// GOptionContext stores G_OPTION_ARG_STRING and G_OPTION_ARG_NONE
		// values and removes the parsed arguments; parsing stops at "--".
		parse(args: readonly string[]): string[] {
			const rest: string[] = args.length ? [args[0]] : [];
			for (let i = 1; i < args.length; i++) {
				const arg = args[i];
				if (arg === '--') {
					rest.push(...args.slice(i));
					break;
				}
				if (arg === '--sm-client-disable') startupOptions.smDisable = true;
				else if (arg.startsWith('--sm-client-id=')) startupOptions.clientId = arg.slice('--sm-client-id='.length);
				else if (arg === '--sm-client-id') {
					if (i + 1 >= args.length) throw new Error('Missing argument for --sm-client-id');
					startupOptions.clientId = args[++i];
				} else rest.push(arg);
			}
			return rest;
		},
	};
}

// xfce-session-client-private.h _xfce_session_client_restart_style_to_xsmp
function restartStyleToXsmp(style: XfceSessionClientRestartStyle): number {
	return style === 'immediately' ? SmRestartImmediately : SmRestartIfRunning;
}

// xfce-session-client.c _xfce_session_client_state_to_string
export function xfceSessionClientStateToString(state: XfceSessionClientState): string {
	return ['DISCONNECTED', 'REGISTERING', 'IDLE', 'SAVING_PHASE_1', 'WAITING_FOR_INTERACT',
		'INTERACTING', 'WAITING_FOR_PHASE_2', 'SAVING_PHASE_2', 'FROZEN'][state] ?? '(unknown)';
}

/**
 * XfceSessionClient with the XfceSessionClientDBus backend. `new` is
 * xfce_session_client_new: it returns the existing instance with one more
 * reference, and dispose() drops one.
 */
export class XfceSessionClient extends GObject {
	// Fields have no initializers: the constructor may return the singleton
	// before super(), which TypeScript only allows without them.
	private services!: XfceSessionClientServices;
	private globals!: ProcessGlobals;
	private refCount!: number;
	private finalized!: boolean;
	private queue!: Promise<void>;
	private handlerSignals!: Map<number, string>;
	private emissions!: { handled: boolean }[];

	// XfceSessionClientPrivate
	private state!: XfceSessionClientState;
	private restartStyle!: XfceSessionClientRestartStyle;
	private priority!: number;
	private clientId!: string | null;
	private currentDirectory!: string;
	private cloneCommand!: string[] | null;
	private restartCommand!: string[] | null;
	private discardCommand!: string[] | null;
	private resumed!: boolean;
	private stateFile!: string | null;
	private desktopFile!: string | null;
	private disconnectRequested!: boolean;
	private autoReconnectInterval!: number;
	private autoReconnectId!: ReturnType<typeof setTimeout> | null;

	// XfceSessionClientDBusPrivate
	private connection!: Bus | null;
	private managerProxy!: XfsmDbusProxy | null;
	private clientObjectPath!: string | null;
	private clientProxy!: XfsmDbusProxy | null;
	private client2Proxy!: XfsmDbusProxy | null;
	private smLacksClient2!: boolean;
	private sentQuitRequested!: boolean;
	private shutdownCancelled!: boolean;

	// xfce-session-client.c xfce_session_client_new, xfce_session_client_new_internal
	// and xfce_session_client_constructor. The properties argument is the
	// g_object_new list the other constructors pass.
	constructor(services: XfceSessionClientServices, properties?: ConstructProperties) {
		let construct = properties;
		const globals = processGlobalsFor(services.pid);
		const startupOptions = globals.startupOptions;
		if (construct === undefined) {
			const parsed = xfceSessionClientParseArgv(startupOptions, startupOptions.argc, startupOptions.argv,
				services.cwd ?? services.env.PWD ?? '/', false);
			construct = { clientId: startupOptions.clientId, restartCommand: parsed.restartCommand, cloneCommand: parsed.cloneCommand };
		}
		if (globals.singleton !== null) {
			globals.singleton.refCount++;
			return globals.singleton;
		}
		super();
		this.services = services;
		this.globals = globals;
		this.refCount = 1;
		this.finalized = false;
		this.queue = Promise.resolve();
		this.handlerSignals = new Map();
		this.emissions = [];

		// xfce_session_client_init
		this.state = XfceSessionClientState.Disconnected;
		this.restartStyle = 'normal';
		this.priority = 0;
		this.clientId = null;
		this.currentDirectory = homeDir(services.env);
		this.cloneCommand = null;
		this.restartCommand = null;
		this.discardCommand = null;
		this.resumed = false;
		this.stateFile = null;
		this.desktopFile = null;
		this.disconnectRequested = true;
		this.autoReconnectInterval = DEFAULT_AUTO_RECONNECT_INTERVAL;
		this.autoReconnectId = null;

		// xfce_session_client_dbus_init
		this.connection = null;
		this.managerProxy = null;
		this.clientObjectPath = null;
		this.clientProxy = null;
		this.client2Proxy = null;
		this.smLacksClient2 = false;
		this.sentQuitRequested = false;
		this.shutdownCancelled = false;

		globals.singleton = this;

		// The construct properties (restart-style, priority, client-id) and
		// then the ones passed. No proxy exists yet, so the setters' vfuncs
		// and sync_commands do nothing, and no handler can see the notifies.
		this.restartStyle = construct.restartStyle ?? 'normal';
		this.priority = (construct.priority ?? XfceSessionClientPriority.Default) & 0xff;
		this.clientId = construct.clientId ?? null;
		if ('currentDirectory' in construct) this.currentDirectory = construct.currentDirectory ?? homeDir(services.env);
		if (construct.restartCommand != null) this.restartCommand = [...construct.restartCommand];
		if (construct.cloneCommand != null) this.cloneCommand = [...construct.cloneCommand];
		// xfce_session_client_constructed: the DESKTOP_AUTOSTART_ID handling is ENABLE_X11 only.
	}

	// xfce-session-client.c xfce_session_client_new_with_argv
	static newWithArgv(services: XfceSessionClientServices, argv: readonly string[], restartStyle: XfceSessionClientRestartStyle, priority: number): XfceSessionClient {
		const parsed = xfceSessionClientParseArgv(processGlobalsFor(services.pid).startupOptions, argv.length, argv, services.cwd ?? services.env.PWD ?? '/', true);
		return new XfceSessionClient(services, {
			restartStyle, priority, clientId: parsed.clientId,
			restartCommand: parsed.restartCommand, cloneCommand: parsed.cloneCommand,
		});
	}

	// xfce-session-client.c xfce_session_client_new_full
	static async newFull(services: XfceSessionClientServices, restartStyle: XfceSessionClientRestartStyle, priority: number,
		resumedClientId: string | null, currentDirectory: string | null, restartCommand: readonly string[] | null, desktopFile: string | null): Promise<XfceSessionClient> {
		const existing = processGlobalsFor(services.pid).singleton !== null;
		const client = new XfceSessionClient(services, { restartStyle, priority, clientId: resumedClientId, currentDirectory, restartCommand });
		// the desktop-file property reads the file, which is asynchronous here
		if (!existing) await client.run(() => client.xfceSessionClientSetDesktopFile(desktopFile));
		return client;
	}

	// xfce-session-client.c xfce_session_client_get
	static get(pid?: number): XfceSessionClient | null {
		return processGlobals.get(pid ?? 0)?.singleton ?? null;
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_finalize and
	// xfce-session-client.c xfce_session_client_finalize, at the last unref
	dispose(): void {
		if (this.finalized || --this.refCount > 0) return;
		this.finalized = true;
		this.xfceSessionClientDbusDoTeardown();

		// the process's globals end with its last client, as the C
		// finalize resets them
		this.globals.singleton = null;
		if (processGlobals.get(this.services.pid ?? 0) === this.globals) processGlobals.delete(this.services.pid ?? 0);

		if (this.autoReconnectId !== null) clearTimeout(this.autoReconnectId);
		this.autoReconnectId = null;
		this.handlerSignals.clear();
		super.dispose();
	}

	// g_signal_connect, with the true-handled accumulator of quit-requested
	// and replaced: emission stops at the first handler returning TRUE.
	connect(name: string, callback: SignalHandler, options: { after?: boolean } = {}): number {
		const base = name.split('::', 1)[0];
		let handler = callback;
		if (TRUE_HANDLED_SIGNALS.has(base)) {
			handler = (sender, ...args) => {
				const emission = this.emissions.at(-1);
				if (emission === undefined) return callback(sender, ...args);
				if (emission.handled) return true;
				if (callback(sender, ...args)) emission.handled = true;
				return emission.handled;
			};
		}
		const id = super.connect(name, handler, options);
		this.handlerSignals.set(id, base);
		return id;
	}

	disconnect(id: number): void {
		this.handlerSignals.delete(id);
		super.disconnect(id);
	}

	// g_signal_has_handler_pending with may_be_blocked FALSE
	private hasHandlerPending(name: string): boolean {
		for (const signal of this.handlerSignals.values()) if (signal === name) return true;
		return false;
	}

	// g_signal_emit for a BOOLEAN__VOID signal with g_signal_accumulator_true_handled
	private emitTrueHandled(name: string): boolean {
		const emission = { handled: false };
		this.emissions.push(emission);
		try { this.emit(name); }
		finally { this.emissions.pop(); }
		return emission.handled;
	}

	private run<T>(task: () => T | Promise<T>): Promise<T> {
		const result = this.queue.then(() => {
			if (this.finalized) throw new Error('XfceSessionClient is disposed');
			return task();
		});
		this.queue = result.then(() => undefined, () => undefined);
		return result;
	}

	private defer(task: () => void | Promise<void>): void {
		const result = this.queue.then(() => this.finalized ? undefined : task());
		this.queue = result.then(() => undefined, error => this.report(error));
	}

	private report(error: unknown): void {
		if (this.services.reportError) this.services.reportError(error);
		else console.error(error);
	}

	// xfce-session-client.c xfce_session_client_get_property
	getProperty<T>(name: string): T {
		switch (name) {
		case 'resumed': return this.resumed as T;
		case 'restart-style': return this.restartStyle as T;
		case 'priority': return this.priority as T;
		case 'client-id': return this.clientId as T;
		case 'current-directory': return this.currentDirectory as T;
		case 'restart-command': return this.restartCommand as T;
		case 'clone-command': return this.cloneCommand as T;
		case 'desktop-file': return this.desktopFile as T;
		case 'auto-reconnect-interval': return this.autoReconnectInterval as T;
		default:
			console.warn("XfceSessionClient: invalid property id for '" + name + "'");
			return undefined as T;
		}
	}

	// xfce-session-client.c xfce_session_client_set_property; client-id is
	// construct-only and resumed is read-only.
	setProperty(name: string, value: unknown): void {
		const report = (error: unknown) => this.report(error);
		switch (name) {
		case 'restart-style': this.setRestartStyle(value as XfceSessionClientRestartStyle).catch(report); break;
		case 'priority': this.setPriority(Number(value)).catch(report); break;
		case 'current-directory': this.setCurrentDirectory(value as string | null).catch(report); break;
		case 'restart-command': this.setRestartCommand(value as string[] | null).catch(report); break;
		case 'clone-command': this.setCloneCommand(value as string[] | null).catch(report); break;
		case 'desktop-file': this.setDesktopFile(value as string | null).catch(report); break;
		case 'auto-reconnect-interval': this.setAutoReconnectInterval(Number(value)).catch(report); break;
		default: console.warn("g_object_set: property '" + name + "' of XfceSessionClient is not writable");
		}
	}

	// xfce-session-client.c sync_commands
	private async syncCommands(): Promise<void> {
		await this.xfceSessionClientDbusSyncCommands();
	}

	// xfce-session-client.c _xfce_session_client_set_client_id. The
	// gdk_x11_set_sm_client_id call is ENABLE_X11 only.
	private async setClientIdInternal(clientId: string | null): Promise<void> {
		if (this.clientId === clientId) return;
		this.clientId = clientId;
		// the restart command embeds the ID, so it has to go back out
		await this.syncCommands();
		this.notify('client-id');
	}

	// xfce-session-client.c _xfce_session_client_set_state
	private setState(newState: XfceSessionClientState): void {
		const oldState = this.state;
		if (oldState === newState) return;
		this.state = newState;
		console.debug('state change: ' + xfceSessionClientStateToString(oldState) + ' -> ' + xfceSessionClientStateToString(newState));
	}

	/** _xfce_session_client_get_state, the library-private state. */
	// xfce-session-client.c _xfce_session_client_get_state
	getState(): XfceSessionClientState {
		return this.state;
	}

	// xfce-session-client.c _xfce_session_client_set_is_resumed
	private setIsResumed(isResumed: boolean): void {
		if (this.resumed !== isResumed) {
			this.resumed = isResumed;
			this.notify('resumed');
		}
	}

	// xfce-session-client.c _xfce_session_client_dup_effective_clone_command
	private dupEffectiveCloneCommand(): string[] | null {
		const command = this.cloneCommand !== null ? this.cloneCommand : this.restartCommand;
		return command === null ? null : commandWithClientId(command, null);
	}

	// xfce-session-client.c _xfce_session_client_dup_effective_restart_command
	private dupEffectiveRestartCommand(): string[] | null {
		return this.restartCommand === null ? null : commandWithClientId(this.restartCommand, this.clientId);
	}

	// xfce-session-client.c _xfce_session_client_dup_effective_discard_command
	private dupEffectiveDiscardCommand(): string[] | null {
		return this.discardCommand === null ? null : [...this.discardCommand];
	}

	private scheduleReconnect(): void {
		const interval = this.autoReconnectInterval < 0 ? MAX_TIMEOUT : Math.min(this.autoReconnectInterval, MAX_TIMEOUT);
		const timer: ReturnType<typeof setTimeout> = setTimeout(() => this.defer(() => this.xfceSessionClientTryReconnect(timer)), interval);
		this.autoReconnectId = timer;
	}

	// xfce-session-client.c xfce_session_client_try_reconnect
	private async xfceSessionClientTryReconnect(timer: ReturnType<typeof setTimeout>): Promise<void> {
		// g_source_remove before the callback ran means it never runs
		if (this.autoReconnectId !== timer) return;
		this.autoReconnectId = null;

		if (this.state === XfceSessionClientState.Disconnected) {
			const result = await this.xfceSessionClientConnect();
			if (!result.ok) {
				console.info('Failed to reconnect to session manager: ' + result.error);
				if (!this.finalized) this.scheduleReconnect();
			}
		}
	}

	// xfce-session-client.c _xfce_session_client_start_auto_reconnect
	private startAutoReconnect(): void {
		if (this.disconnectRequested || this.autoReconnectInterval <= 0 || this.autoReconnectId !== null) return;
		this.scheduleReconnect();
	}

	// xfce-session-client.c _xfce_session_client_replaced_should_reconnect
	private replacedShouldReconnect(): boolean {
		if (this.hasHandlerPending('replaced')) return this.emitTrueHandled('replaced');
		// With no signal handler connected, the default is whether or not
		// auto-reconnect is enabled.
		return this.autoReconnectInterval > 0;
	}

	// xfce-session-client.c xfce_session_client_set_client_id
	private async xfceSessionClientSetClientId(clientId: string | null): Promise<void> {
		if (this.isConnected()) {
			console.error("xfce_session_client_set_client_id: assertion '!xfce_session_client_is_connected (session_client)' failed");
			return;
		}
		await this.setClientIdInternal(clientId);
	}

	// xfce-session-client.c xfce_session_client_set_auto_reconnect_interval
	private xfceSessionClientSetAutoReconnectInterval(autoReconnectIntervalMs: number): void {
		if (!(autoReconnectIntervalMs === -1 || autoReconnectIntervalMs > 0)) {
			console.error("xfce_session_client_set_auto_reconnect_interval: assertion 'auto_reconnect_interval_ms == -1 || auto_reconnect_interval_ms > 0' failed");
			return;
		}
		if (this.autoReconnectInterval === autoReconnectIntervalMs) return;
		this.autoReconnectInterval = autoReconnectIntervalMs;
		this.notify('auto-reconnect-interval');
	}

	// xfce-session-client.c xfce_session_client_connect
	private async xfceSessionClientConnect(): Promise<XfceSessionClientConnectResult> {
		if (this.globals.startupOptions.smDisable) return { ok: true };
		this.disconnectRequested = false;
		return this.xfceSessionClientDbusConnect();
	}

	// xfce-session-client.c xfce_session_client_disconnect and
	// _xfce_session_client_disconnect_internal
	private async xfceSessionClientDisconnect(): Promise<void> {
		if (this.globals.startupOptions.smDisable) return;
		if (this.autoReconnectId !== null) clearTimeout(this.autoReconnectId);
		this.autoReconnectId = null;
		this.disconnectRequested = true;
		await this.xfceSessionClientDbusDisconnect();
	}

	// xfce-session-client.c xfce_session_client_discard
	private async xfceSessionClientDiscard(): Promise<void> {
		if (this.globals.startupOptions.smDisable) return;
		await this.xfceSessionClientDbusDiscard();
	}

	// xfce-session-client.c xfce_session_client_real_disconnect
	private xfceSessionClientRealDisconnect(): void {
		this.setState(XfceSessionClientState.Disconnected);
	}

	// xfce-session-client.c xfce_session_client_real_discard
	private async xfceSessionClientRealDiscard(): Promise<void> {
		await this.xfceSessionClientDisconnect();
		await this.xfceSessionClientSetClientId(null);
	}

	// xfce-session-client.c xfce_session_client_set_desktop_file
	private async xfceSessionClientSetDesktopFile(desktopFile: string | null): Promise<void> {
		if (desktopFile === null && this.desktopFile !== null) {
			console.error("xfce_session_client_set_desktop_file: assertion 'desktop_file != NULL || priv->desktop_file == NULL' failed");
			return;
		}
		if (desktopFile === null || this.desktopFile === desktopFile) return;

		const fs = this.services.fs;
		let path = desktopFile;
		if (!path.startsWith('/')) {
			const realDesktopFile = fs ? await xfceResourceLookup({ env: this.services.env, fs }, XfceResourceType.Data, 'applications/' + desktopFile) : null;
			if (!realDesktopFile) {
				console.warn('Cannot find file "' + desktopFile + '" in the standard search path');
				return;
			}
			path = realDesktopFile;
		}

		// xfce_rc_simple_open (desktop_file, TRUE)
		let rcfile: Map<string, Map<string, string>>;
		try {
			if (!fs) throw new Error('no file system');
			rcfile = readXfceRc(await fs.readFile(path), messagesLocale(this.services.env));
		} catch {
			console.warn('Unable to open "' + path + '"');
			return;
		}

		const group = rcfile.get('Desktop Entry');
		if (group === undefined) {
			console.warn('File "' + path + '" is not a valid .desktop file');
			return;
		}

		this.desktopFile = path;

		const applicationName = this.services.applicationName;
		if (applicationName && !applicationName.get()) {
			const name = group.get('Name');
			if (name) applicationName.set(name);
		}

		const defaultIcon = this.services.defaultIcon;
		if (defaultIcon && !defaultIcon.has()) {
			const icon = group.get('Icon');
			if (icon) {
				if (icon.startsWith('/')) defaultIcon.setFromFile(icon);
				else defaultIcon.setName(icon);
			}
		}

		const exec = group.get('Exec');
		if (exec) {
			// FIXME upstream: pull out the %-var substitutions first
			let cloneArgv: string[] | null = null;
			try { cloneArgv = shellArgv(exec); }
			catch { /* g_shell_parse_argv failed; no clone command */ }
			if (cloneArgv !== null) await this.xfceSessionClientSetCloneCommand(cloneArgv);
		}

		await this.xfceSessionClientDbusSetDesktopFile(this.desktopFile);
	}

	// xfce-session-client.c xfce_session_client_request_shutdown
	private async xfceSessionClientRequestShutdown(shutdownHint: XfceSessionClientShutdownHint): Promise<void> {
		if (this.globals.startupOptions.smDisable) return;
		await this.xfceSessionClientDbusRequestShutdown(shutdownHint);
	}

	// xfce-session-client.c xfce_session_client_set_restart_style
	private async xfceSessionClientSetRestartStyle(restartStyle: XfceSessionClientRestartStyle): Promise<void> {
		if (this.restartStyle === restartStyle) return;
		this.restartStyle = restartStyle;
		await this.xfceSessionClientDbusSetRestartStyleHint(restartStyleToXsmp(restartStyle));
		this.notify('restart-style');
	}

	// xfce-session-client.c xfce_session_client_set_priority; the guint8
	// parameter truncates
	private async xfceSessionClientSetPriority(priority: number): Promise<void> {
		priority &= 0xff;
		if (this.priority === priority) return;
		this.priority = priority;
		await this.xfceSessionClientDbusSetPriority(priority);
		this.notify('priority');
	}

	// xfce-session-client.c xfce_session_client_set_current_directory
	private async xfceSessionClientSetCurrentDirectory(currentDirectory: string | null): Promise<void> {
		const directory = currentDirectory ?? homeDir(this.services.env);
		if (this.currentDirectory === directory) return;
		this.currentDirectory = directory;
		await this.xfceSessionClientDbusSetCurrentDirectory(directory);
		this.notify('current-directory');
	}

	// xfce-session-client.c xfce_session_client_set_clone_command
	private async xfceSessionClientSetCloneCommand(cloneCommand: readonly string[] | null): Promise<void> {
		if (this.cloneCommand === cloneCommand || (this.cloneCommand === null && cloneCommand === null) ||
			(this.cloneCommand !== null && cloneCommand !== null && strvEqual(this.cloneCommand, cloneCommand))) return;
		this.cloneCommand = cloneCommand === null ? null : [...cloneCommand];
		await this.syncCommands();
		this.notify('clone-command');
	}

	// xfce-session-client.c xfce_session_client_set_restart_command
	private async xfceSessionClientSetRestartCommand(restartCommand: readonly string[] | null): Promise<void> {
		if (this.restartCommand === restartCommand || (this.restartCommand === null && restartCommand === null) ||
			(this.restartCommand !== null && restartCommand !== null && strvEqual(this.restartCommand, restartCommand))) return;
		this.restartCommand = restartCommand === null ? null : [...restartCommand];
		await this.syncCommands();
		this.notify('restart-command');
	}

	// g_file_test (path, G_FILE_TEST_EXISTS)
	private async fileExists(path: string): Promise<boolean> {
		try {
			await this.services.fs!.stat(path);
			return true;
		} catch { return false; }
	}

	// g_file_test (path, G_FILE_TEST_IS_REGULAR | G_FILE_TEST_IS_SYMLINK)
	private async fileIsRegularOrSymlink(path: string): Promise<boolean> {
		const fs = this.services.fs!;
		try {
			if (fs.lstat && (await fs.lstat(path)).symlink) return true;
		} catch { /* lstat failed; stat decides */ }
		try {
			const info = await fs.stat(path);
			return (info.kind ?? (info.directory ? 'directory' : 'regular')) === 'regular';
		} catch { return false; }
	}

	// xfce-session-client.c xfce_session_client_get_state_file
	private async xfceSessionClientGetStateFile(): Promise<string | null> {
		if (!this.clientId) return null;
		if (this.stateFile) return this.stateFile;

		const prgname = this.services.prgname || 'unknown';
		const printed = 'sessions/' + prgname + '-' + this.clientId + '.state';
		const resource = printed.slice(0, 9) + printed.slice(9).replace(/\//g, '_');

		const fs = this.services.fs;
		const resources = fs ? { env: this.services.env, fs } : null;
		this.stateFile = resources ? await xfceResourceSaveLocation(resources, XfceResourceType.State, resource, true) : null;
		if (this.stateFile === null) {
			console.error('XfceSessionClient: Unable to create state file as "$XDG_STATE_HOME/' + resource + '"');
		} else {
			if (!await this.fileExists(this.stateFile)) {
				// Try to migrate from the old location, if it exists.
				const oldStateFile = await xfceResourceSaveLocation(resources!, XfceResourceType.Cache, resource, false);
				if (oldStateFile !== null && await this.fileIsRegularOrSymlink(oldStateFile)) {
					let renamed = false;
					try {
						if (fs!.rename) {
							await fs!.rename(oldStateFile, this.stateFile);
							renamed = true;
						}
					} catch { /* rename failed; copy below */ }
					if (!renamed) {
						try {
							const contents = await fs!.readFile(oldStateFile);
							if (!fs!.writeFileAtomic) throw new Error('no atomic write');
							await fs!.writeFileAtomic(this.stateFile, contents);
							await fs!.unlink?.(oldStateFile);
						} catch { /* g_file_get_contents or g_file_set_contents failed */ }
					}
				}
			}

			this.discardCommand = ['rm', '-rf', this.stateFile];
			await this.syncCommands();
		}

		return this.stateFile;
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_connect
	private async xfceSessionClientDbusConnect(): Promise<XfceSessionClientConnectResult> {
		const fail = (error: unknown): XfceSessionClientConnectResult => {
			this.xfceSessionClientDbusDoTeardown();
			this.setState(XfceSessionClientState.Disconnected);
			return { ok: false, error: gErrorMessage(error) };
		};
		const disposed = { ok: false, error: 'XfceSessionClient was disposed' };

		this.setState(XfceSessionClientState.Registering);

		// g_bus_get_sync: the session bus is the process's PlatformServices.bus,
		// which is already open. The Bus has no "closed" notification, so
		// dbus_connection_closed is not connected.
		if (this.connection === null) this.connection = this.services.bus;

		if (this.managerProxy === null) {
			try { this.managerProxy = await this.proxyNewSync(SM_PATH, MANAGER_INTERFACE, MANAGER_SIGNALS); }
			catch (error) { return this.finalized ? disposed : fail(error); }
			this.managerProxy.notifyNameOwner = proxy => this.dbusSmNameOwnerChanged(proxy);
		}

		if (this.clientObjectPath === null) {
			const clientId = this.clientId;
			let ret = true;
			let error: unknown = null;

			this.smLacksClient2 = false;

			try {
				const [actualClientId, clientObjectPath, isResumed] = await this.managerProxy.call('RegisterClient2', 's', [clientId ?? '']);
				if (this.finalized) return disposed;
				this.clientObjectPath = String(clientObjectPath);
				await this.setClientIdInternal(String(actualClientId));
				this.setIsResumed(Boolean(isResumed));
			} catch (error1) {
				if (this.finalized) return disposed;
				if (dbusErrorName(error1) === DBUS_ERROR_UNKNOWN_METHOD) {
					console.debug('RegisterClient2() not supported; falling back to RegisterClient()');

					// g_path_get_basename, then cut at the last ".desktop"
					let appId = '';
					const desktopFile = this.desktopFile;
					if (desktopFile !== null) {
						appId = desktopFile.replace(/\/+$/, '').split('/').pop() || '/';
						const ext = appId.lastIndexOf('.desktop');
						if (ext >= 0) appId = appId.slice(0, ext);
					}

					// g_strdup (client_id) is NULL for a client with no ID and an
					// app id, which g_variant_new_string rejects; send "" for it
					const registerClientId = !appId && !clientId ? crypto.randomUUID() : clientId ?? '';

					try {
						const [clientObjectPath] = await this.managerProxy!.call('RegisterClient', 'ss', [appId, registerClientId]);
						this.clientObjectPath = String(clientObjectPath);
					} catch (registerError) {
						ret = false;
						error = registerError;
					}
					if (this.finalized) return disposed;
					this.smLacksClient2 = true;
				} else {
					ret = false;
					error = error1;
				}
			}

			if (!ret) return fail(error);

			this.clientProxy?.dispose();
			this.clientProxy = null;
			this.client2Proxy?.dispose();
			this.client2Proxy = null;
		}

		if (this.clientProxy === null) {
			let proxy: XfsmDbusProxy;
			try { proxy = await this.proxyNewSync(this.clientObjectPath!, CLIENT_INTERFACE, CLIENT_SIGNALS); }
			catch (error) { return this.finalized ? disposed : fail(error); }
			this.clientProxy = proxy;

			if (this.smLacksClient2) {
				let actualClientId: string;
				try { actualClientId = String((await proxy.call('GetID', '', []))[0]); }
				catch (error) { return this.finalized ? disposed : fail(error); }
				if (this.finalized) return disposed;
				if (this.clientId === actualClientId) this.setIsResumed(true);
				await this.setClientIdInternal(actualClientId);
			}

			proxy.notifyNameOwner = changed => this.dbusSmNameOwnerChanged(changed);
			proxy.gSignal = (member, args) => {
				if (member === 'QueryEndSession') return this.dbussmQueryEndSession(Number(args[0]), proxy);
				if (member === 'EndSession') return this.dbussmEndSession(Number(args[0]), proxy);
				if (member === 'CancelEndSession') return this.dbussmCancelEndSession();
				if (member === 'Stop') return this.dbussmStop();
			};
		}

		if (this.client2Proxy === null && !this.smLacksClient2) {
			let proxy: XfsmDbusProxy;
			try { proxy = await this.proxyNewSync(this.clientObjectPath!, CLIENT2_INTERFACE, CLIENT2_SIGNALS); }
			catch (error) { return this.finalized ? disposed : fail(error); }
			this.client2Proxy = proxy;

			proxy.notifyNameOwner = changed => this.dbusSmNameOwnerChanged(changed);
			proxy.gSignal = member => {
				if (member === 'RequestSaveState') return this.dbussmRequestSaveState(proxy);
				if (member === 'Replaced') return this.dbussmReplaced();
			};
		}

		await this.xfceSessionClientDbusSetInitialProperties();
		if (this.finalized) return disposed;
		this.setState(XfceSessionClientState.Idle);

		return { ok: true };
	}

	// gdbus-codegen xfsm_dbus_*_proxy_new_sync on priv->connection
	private async proxyNewSync(objectPath: string, interfaceName: string, signals: Readonly<Record<string, string>>): Promise<XfsmDbusProxy> {
		const proxy = new XfsmDbusProxy(this.connection!, SM_NAME, objectPath, interfaceName, signals, task => this.defer(task));
		await proxy.init();
		if (this.finalized) {
			proxy.dispose();
			throw new Error('XfceSessionClient was disposed');
		}
		return proxy;
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_disconnect
	private async xfceSessionClientDbusDisconnect(): Promise<void> {
		if (this.managerProxy !== null && this.clientObjectPath !== null) {
			try {
				await this.managerProxy.call('UnregisterClient', 'o', [this.clientObjectPath]);
			} catch (error) {
				// Ignore "client ID not found" errors, since if we were
				// replaced, our object path is gone.
				if (dbusErrorName(error) !== XFSM_ERROR_GENERAL) {
					console.info('Failed to unregister client from session manager: ' + gErrorMessage(error));
				}
			}
		}

		this.xfceSessionClientDbusDoTeardown();

		this.xfceSessionClientRealDisconnect();
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_discard
	private async xfceSessionClientDbusDiscard(): Promise<void> {
		await this.xfceSessionClientDbusSetRestartStyleHint(SmRestartNever);
		await this.xfceSessionClientRealDiscard();
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_request_shutdown
	private async xfceSessionClientDbusRequestShutdown(shutdownHint: XfceSessionClientShutdownHint): Promise<void> {
		const proxy = this.managerProxy;
		if (proxy === null) return;
		try {
			switch (shutdownHint) {
			case 'ask': await proxy.call('Logout', 'bb', [true, true]); break;
			case 'logout': await proxy.call('Logout', 'bb', [false, true]); break;
			case 'halt': await proxy.call('Shutdown', 'b', [true]); break;
			case 'reboot': await proxy.call('Restart', 'b', [true]); break;
			}
		} catch (error) {
			console.info('Failed to request shutdown (hint=' + shutdownHintValues[shutdownHint] + '): ' + gErrorMessage(error));
		}
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_is_connected. The
	// shared bus cannot close under the client (g_dbus_connection_is_closed).
	private xfceSessionClientDbusIsConnected(): boolean {
		return this.connection !== null
			&& this.managerProxy !== null
			&& this.managerProxy.nameOwner !== null
			&& this.clientProxy !== null
			&& this.clientProxy.nameOwner !== null
			&& this.clientObjectPath !== null;
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_set_property: an
	// a{sv} with one entry
	private async xfceSessionClientDbusSetProperty(name: string, value: Variant): Promise<void> {
		const proxy = this.clientProxy;
		if (proxy === null) {
			console.error("xfce_session_client_dbus_set_property: assertion 'XFSM_DBUS_IS_CLIENT (priv->client_proxy)' failed");
			return;
		}
		try { await proxy.call('SetSmProperties', 'a{sv}', [[[name, value]]]); }
		catch (error) { console.info("Failed to set session manager property '" + name + "': " + gErrorMessage(error)); }
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_delete_property
	private async xfceSessionClientDbusDeleteProperty(name: string): Promise<void> {
		const proxy = this.clientProxy;
		if (proxy === null) {
			console.error("xfce_session_client_dbus_delete_property: assertion 'XFSM_DBUS_IS_CLIENT (priv->client_proxy)' failed");
			return;
		}
		try { await proxy.call('DeleteSmProperties', 'as', [[name]]); }
		catch (error) { console.info("Failed to delete session manager property '" + name + "': " + gErrorMessage(error)); }
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_set_desktop_file
	private async xfceSessionClientDbusSetDesktopFile(desktopFile: string | null): Promise<void> {
		if (this.clientProxy === null) return;
		if (desktopFile !== null) await this.xfceSessionClientDbusSetProperty(GsmDesktopFile, { signature: 's', value: desktopFile });
		else await this.xfceSessionClientDbusDeleteProperty(GsmDesktopFile);
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_set_priority
	private async xfceSessionClientDbusSetPriority(priority: number): Promise<void> {
		if (this.clientProxy === null) return;
		await this.xfceSessionClientDbusSetProperty(GsmPriority, { signature: 'y', value: priority });
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_set_current_directory
	private async xfceSessionClientDbusSetCurrentDirectory(currentDirectory: string | null): Promise<void> {
		if (this.clientProxy === null) return;
		if (currentDirectory !== null) await this.xfceSessionClientDbusSetProperty(SmCurrentDirectory, { signature: 's', value: currentDirectory });
		else await this.xfceSessionClientDbusDeleteProperty(SmCurrentDirectory);
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_sync_commands. The
	// a{sv} keeps insertion order, where the C GVariantDict is a hash table.
	private async xfceSessionClientDbusSyncCommands(): Promise<void> {
		const proxy = this.clientProxy;
		if (proxy === null) return;

		const toSet: [string, Variant][] = [];
		const toDelete: string[] = [];

		const cloneCommand = this.dupEffectiveCloneCommand();
		if (cloneCommand !== null && cloneCommand.length > 0) toSet.push([SmCloneCommand, { signature: 'as', value: cloneCommand }]);
		else toDelete.push(SmCloneCommand);

		const restartCommand = this.dupEffectiveRestartCommand();
		if (restartCommand !== null && restartCommand.length > 0) toSet.push([SmRestartCommand, { signature: 'as', value: restartCommand }]);
		else toDelete.push(SmRestartCommand);

		const discardCommand = this.dupEffectiveDiscardCommand();
		if (discardCommand !== null && discardCommand.length > 0) toSet.push([SmDiscardCommand, { signature: 'as', value: discardCommand }]);
		else toDelete.push(SmDiscardCommand);

		if (toDelete.length > 0) {
			try { await proxy.call('DeleteSmProperties', 'as', [toDelete]); }
			catch (error) { console.info('Failed to delete session manager command properties: ' + gErrorMessage(error)); }
		}

		if (toSet.length > 0) {
			try { await proxy.call('SetSmProperties', 'a{sv}', [toSet]); }
			catch (error) { console.info('Failed to set session manager command properties: ' + gErrorMessage(error)); }
		}
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_set_restart_style_hint
	private async xfceSessionClientDbusSetRestartStyleHint(hint: number): Promise<void> {
		if (this.clientProxy === null) return;
		await this.xfceSessionClientDbusSetProperty(SmRestartStyleHint, { signature: 'y', value: hint });
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_do_teardown
	private xfceSessionClientDbusDoTeardown(): void {
		this.smLacksClient2 = false;
		this.clientObjectPath = null;
		this.client2Proxy?.dispose();
		this.client2Proxy = null;
		this.clientProxy?.dispose();
		this.clientProxy = null;
		this.managerProxy?.dispose();
		this.managerProxy = null;
		// no "closed" handler was connected to the shared bus
		this.connection = null;
	}

	// xfce-session-client-dbus.c dbussm_request_save_state
	private async dbussmRequestSaveState(client2Proxy: XfsmDbusProxy): Promise<void> {
		this.setState(XfceSessionClientState.SavingPhase1);
		this.emit('save-state');

		try { await client2Proxy.call('StateSaved', 'b', [true]); }
		catch (error) { console.info('Failed to inform session manager of completed save: ' + gErrorMessage(error)); }

		this.setState(XfceSessionClientState.Idle);
	}

	// gio/gdesktopappinfo.c g_desktop_app_info_new_from_filename and
	// g_app_info_get_display_name, read with XfceRc. The TryExec and Exec
	// program lookups of g_desktop_app_info_load_from_keyfile are left out:
	// the file is the one this client registered with.
	private async desktopAppInfoDisplayName(path: string): Promise<string | null> {
		const fs = this.services.fs;
		if (!fs) return null;
		let rc: Map<string, Map<string, string>>;
		try { rc = readXfceRc(await fs.readFile(path), messagesLocale(this.services.env)); }
		catch { return null; }
		// GKeyFile refuses keys before the first group, which must be Desktop Entry
		const groups = [...rc.keys()];
		if (rc.get('[NULL]')?.size || groups[1] !== 'Desktop Entry') return null;
		const group = rc.get('Desktop Entry')!;
		if (group.get('Type') !== 'Application') return null;
		return group.get('X-GNOME-FullName') ?? group.get('Name') ?? null;
	}

	// xfce-session-client-dbus.c dbussm_query_end_session
	private async dbussmQueryEndSession(endSessionMode: number, clientProxy: XfsmDbusProxy): Promise<void> {
		let cancel = false;
		this.shutdownCancelled = false;

		this.sentQuitRequested = endSessionMode === XFSM_END_SESSION_MODE_NORMAL;
		if (this.sentQuitRequested) cancel = this.emitTrueHandled('quit-requested');

		let reason: string | null = null;
		if (cancel) {
			let appName: string | null = null;
			const desktopFile = this.desktopFile;
			if (desktopFile !== null) appName = await this.desktopAppInfoDisplayName(desktopFile);
			if (appName === null) appName = this.services.prgname ?? null;
			if (appName === null) appName = '(unknown)';
			reason = "Application '" + appName + "' cancelled logout";
		}

		if (!this.shutdownCancelled) {
			try { await clientProxy.call('EndSessionResponse', 'bs', [!cancel, reason ?? '']); }
			catch (error) { console.info('Failed to respond to end session query: ' + gErrorMessage(error)); }
		}

		this.shutdownCancelled = false;
	}

	// xfce-session-client-dbus.c dbussm_end_session
	private async dbussmEndSession(_endSessionMode: number, clientProxy: XfsmDbusProxy): Promise<void> {
		this.setState(XfceSessionClientState.SavingPhase1);
		this.emit('save-state');
		this.setState(XfceSessionClientState.Frozen);

		try { await clientProxy.call('EndSessionResponse', 'bs', [true, '']); }
		catch (error) { console.info('Failed to respond to end session: ' + gErrorMessage(error)); }
	}

	// xfce-session-client-dbus.c dbussm_cancel_end_session
	private dbussmCancelEndSession(): void {
		this.shutdownCancelled = true;
		this.setState(XfceSessionClientState.Idle);

		if (this.sentQuitRequested) {
			this.emit('quit-cancelled');
			this.sentQuitRequested = false;
		}
	}

	// xfce-session-client-dbus.c dbussm_replaced
	private async dbussmReplaced(): Promise<void> {
		await this.xfceSessionClientDisconnect();

		if (this.replacedShouldReconnect()) {
			await this.setClientIdInternal(null);

			const result = await this.xfceSessionClientConnect();
			if (!result.ok) {
				console.info('Failed to reconnect to session manager after session replaced: ' + result.error);
				this.startAutoReconnect();
			}
		}
	}

	// xfce-session-client-dbus.c dbussm_stop
	private dbussmStop(): void {
		this.setState(XfceSessionClientState.Frozen);

		if (this.hasHandlerPending('quit')) {
			this.emit('quit');
			return;
		}
		console.debug('XfceSessionClient will now call exit(0) which will abort your application. ' +
			'If you want to handle this yourself, you can implement the "quit"-signal.');
		if (this.services.exit) this.services.exit(0);
		else throw new XfceSessionClientExit(0);
	}

	// xfce-session-client-dbus.c xfce_session_client_dbus_set_initial_properties
	private async xfceSessionClientDbusSetInitialProperties(): Promise<void> {
		const proxy = this.clientProxy;
		if (proxy === null) {
			console.error("xfce_session_client_dbus_set_initial_properties: assertion 'XFSM_DBUS_IS_CLIENT (priv->client_proxy)' failed");
			return;
		}
		const env = this.services.env;
		const dict: [string, Variant][] = [
			[SmUserID, { signature: 's', value: this.services.userName ?? (env.USER || env.LOGNAME || 'somebody') }],
			[SmRestartStyleHint, { signature: 'y', value: restartStyleToXsmp(this.restartStyle) }],
			[SmProcessID, { signature: 's', value: String(this.services.pid ?? 0) }],
			[SmCurrentDirectory, { signature: 's', value: this.currentDirectory }],
			[GsmPriority, { signature: 'y', value: this.priority }],
		];

		const prgname = this.services.prgname ?? null;
		if (prgname !== null) dict.push([SmProgram, { signature: 's', value: prgname }]);

		if (this.desktopFile !== null) dict.push([GsmDesktopFile, { signature: 's', value: this.desktopFile }]);

		const cloneCommand = this.dupEffectiveCloneCommand();
		if (cloneCommand !== null && cloneCommand.length > 0) dict.push([SmCloneCommand, { signature: 'as', value: cloneCommand }]);

		const restartCommand = this.dupEffectiveRestartCommand();
		if (restartCommand !== null && restartCommand.length > 0) dict.push([SmRestartCommand, { signature: 'as', value: restartCommand }]);

		const discardCommand = this.dupEffectiveDiscardCommand();
		if (discardCommand !== null && discardCommand.length > 0) dict.push([SmDiscardCommand, { signature: 'as', value: discardCommand }]);

		try { await proxy.call('SetSmProperties', 'a{sv}', [dict]); }
		catch (error) { console.info('Failed to set initial session manager properties ' + gErrorMessage(error)); }
	}

	// xfce-session-client-dbus.c dbus_sm_name_owner_changed
	private dbusSmNameOwnerChanged(proxy: XfsmDbusProxy): void {
		if (proxy.nameOwner !== null) return;
		// Only the D-Bus side is torn down; in C the XfceSessionClientWlXdg
		// subclass may outlive the session manager.
		this.xfceSessionClientDbusDoTeardown();
		if (!this.isConnected()) {
			this.startAutoReconnect();
			this.setState(XfceSessionClientState.Disconnected);
		}
	}

	// public API: one queued task per C call

	/** xfce_session_client_set_client_id */
	setClientId(clientId: string | null): Promise<void> {
		return this.run(() => this.xfceSessionClientSetClientId(clientId));
	}

	/** xfce_session_client_set_auto_reconnect_interval; -1 disables it. */
	setAutoReconnectInterval(autoReconnectIntervalMs: number): Promise<void> {
		return this.run(() => this.xfceSessionClientSetAutoReconnectInterval(autoReconnectIntervalMs));
	}

	/** xfce_session_client_connect */
	connectToSessionManager(): Promise<XfceSessionClientConnectResult> {
		return this.run(() => this.xfceSessionClientConnect());
	}

	/** xfce_session_client_disconnect */
	disconnectFromSessionManager(): Promise<void> {
		return this.run(() => this.xfceSessionClientDisconnect());
	}

	/** xfce_session_client_discard */
	discard(): Promise<void> {
		return this.run(() => this.xfceSessionClientDiscard());
	}

	/** xfce_session_client_set_desktop_file */
	setDesktopFile(desktopFile: string | null): Promise<void> {
		return this.run(() => this.xfceSessionClientSetDesktopFile(desktopFile));
	}

	/** xfce_session_client_request_shutdown */
	requestShutdown(shutdownHint: XfceSessionClientShutdownHint): Promise<void> {
		return this.run(() => this.xfceSessionClientRequestShutdown(shutdownHint));
	}

	/** xfce_session_client_set_restart_style */
	setRestartStyle(restartStyle: XfceSessionClientRestartStyle): Promise<void> {
		return this.run(() => this.xfceSessionClientSetRestartStyle(restartStyle));
	}

	/** xfce_session_client_set_priority */
	setPriority(priority: number): Promise<void> {
		return this.run(() => this.xfceSessionClientSetPriority(priority));
	}

	/** xfce_session_client_set_current_directory */
	setCurrentDirectory(currentDirectory: string | null): Promise<void> {
		return this.run(() => this.xfceSessionClientSetCurrentDirectory(currentDirectory));
	}

	/** xfce_session_client_set_clone_command */
	setCloneCommand(cloneCommand: readonly string[] | null): Promise<void> {
		return this.run(() => this.xfceSessionClientSetCloneCommand(cloneCommand));
	}

	/** xfce_session_client_set_restart_command */
	setRestartCommand(restartCommand: readonly string[] | null): Promise<void> {
		return this.run(() => this.xfceSessionClientSetRestartCommand(restartCommand));
	}

	/** xfce_session_client_get_state_file */
	getStateFile(): Promise<string | null> {
		return this.run(() => this.xfceSessionClientGetStateFile());
	}

	// xfce-session-client.c xfce_session_client_is_connected
	isConnected(): boolean {
		return this.xfceSessionClientDbusIsConnected();
	}

	// xfce-session-client.c xfce_session_client_is_resumed
	isResumed(): boolean {
		return this.resumed;
	}

	// xfce-session-client.c xfce_session_client_get_restart_style
	getRestartStyle(): XfceSessionClientRestartStyle {
		return this.restartStyle;
	}

	// xfce-session-client.c xfce_session_client_get_priority
	getPriority(): number {
		return this.priority;
	}

	// xfce-session-client.c xfce_session_client_get_client_id
	getClientId(): string | null {
		return this.clientId;
	}

	// xfce-session-client.c xfce_session_client_get_current_directory
	getCurrentDirectory(): string {
		return this.currentDirectory;
	}

	// xfce-session-client.c xfce_session_client_get_clone_command
	getCloneCommand(): readonly string[] | null {
		return this.cloneCommand;
	}

	// xfce-session-client.c xfce_session_client_get_restart_command
	getRestartCommand(): readonly string[] | null {
		return this.restartCommand;
	}

	// xfce-session-client.c xfce_session_client_add_window. The D-Bus
	// backend has no add_window vfunc; only the checks remain.
	addWindow(window: unknown, name: string): void {
		if (window == null) console.error("xfce_session_client_add_window: assertion 'GTK_IS_WINDOW (window)' failed");
		else if (!name) console.error("xfce_session_client_add_window: assertion '!xfce_str_is_empty (name)' failed");
	}

	// xfce-session-client.c xfce_session_client_restore_window. The D-Bus
	// backend has no restore_window vfunc.
	restoreWindow(window: unknown, name: string): void {
		if (window == null) console.error("xfce_session_client_restore_window: assertion 'GTK_IS_WINDOW (window)' failed");
		else if (!name) console.error("xfce_session_client_restore_window: assertion '!xfce_str_is_empty (name)' failed");
	}

	// xfce-session-client.c xfce_session_client_rename_window. The D-Bus
	// backend has no rename_window vfunc.
	renameWindow(window: unknown, newName: string): void {
		if (window == null) console.error("xfce_session_client_rename_window: assertion 'GTK_IS_WINDOW (window)' failed");
		else if (!newName) console.error("xfce_session_client_rename_window: assertion '!xfce_str_is_empty (new_name)' failed");
	}

	// xfce-session-client.c xfce_session_client_remove_window. The D-Bus
	// backend has no remove_window vfunc.
	removeWindow(name: string): void {
		if (!name) console.error("xfce_session_client_remove_window: assertion '!xfce_str_is_empty (name)' failed");
	}
}
