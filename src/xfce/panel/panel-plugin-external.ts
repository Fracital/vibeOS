// xfce4-panel e801d6e2, panel/panel-plugin-external.c and panel-plugin-external.h.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later.
//
// The abstract provider of a plugin that runs in another process. The worker
// owns it: GtkWidget realize and unrealize are the plugin being placed on and
// taken off a mapped panel, and the process, child watch, kill and dialog go
// through ExternalPluginHost (launcher.spawn, launcher.waitForExit,
// processes.signal and the panel view). GLib main loop sources map to the
// injectable scheduler, so the order of idle, timeout and child watch
// callbacks stays testable.
import type { Variant } from '../../vgtk/platform/index.ts';
import type { Rgba } from './panel-base-window.ts';
import type { PanelCoreProvider } from './panel-module.ts';

// libxfce4panel/xfce-panel-plugin-provider.h
export enum ProviderSignal {
	MovePlugin = 0,
	ExpandPlugin,
	CollapsePlugin,
	SmallPlugin,
	UnsmallPlugin,
	LockPanel,
	UnlockPanel,
	RemovePlugin,
	AddNewItems,
	PanelPreferences,
	PanelLogout,
	PanelAbout,
	PanelHelp,
	ShowConfigure,
	ShowAbout,
	FocusPlugin,
	ShrinkPlugin,
	UnshrinkPlugin,
}

export enum ProviderPropType {
	SetSize,
	SetIconSize,
	SetDarkMode,
	SetMode,
	SetScreenPosition,
	SetBackgroundAlpha,
	SetNrows,
	SetLocked,
	SetSensitive,
	ActionRemoved,
	ActionSave,
	ActionQuit,
	ActionQuitForRestart,
	ActionBackgroundUnset,
	ActionShowConfigure,
	ActionShowAbout,
	ActionAskRemove,
	EventHidden,
	SetOpacity,
	SetBackgroundColor,
	SetBackgroundImage,
	SetMonitor,
	SetGeometry,
}

export enum PluginExit {
	Success = 0,
	Failure,
	ArgumentsFailed,
	PreinitFailed,
	CheckFailed,
	NoProvider,
	NameLost,
	SuccessAndRestart,
}

export enum PluginArgv {
	Argv0 = 0,
	Filename,
	UniqueId,
	SocketId,
	Name,
	DisplayName,
	Comment,
	Arguments,
}

export enum ExternalPluginMode { Horizontal, Vertical, Deskbar }

// common/panel-private.h
export const PANEL_PLUGIN_AUTO_RESTART = 60;
export const OFFSCREEN = -9999;

// Linux signal numbers, which the guest kernel uses in wait statuses too.
export const SIGUSR1 = 10;
export const SIGTERM = 15;

// sys/wait.h macros on a raw POSIX wait status (launcher.waitForExit).
export const wIfExited = (status: number): boolean => (status & 0x7f) === 0;
export const wExitStatus = (status: number): number => (status >> 8) & 0xff;
export const wIfSignaled = (status: number): boolean => (status & 0x7f) !== 0 && (status & 0x7f) !== 0x7f;
export const wTermSig = (status: number): number => status & 0x7f;

// A GValue as the provider queue holds it: its GType decides the GVariant
// type the wrapper receives, so the type stays next to the value.
export type GValue =
	| { type: 'boolean'; value: boolean }
	| { type: 'int'; value: number }
	| { type: 'uint'; value: number }
	| { type: 'int64'; value: bigint }
	| { type: 'uint64'; value: bigint }
	| { type: 'double'; value: number }
	| { type: 'string'; value: string }
	| { type: 'variant'; value: Variant }
	| { type: 'uchar'; value: number }
	| { type: 'strv'; value: string[] };

export interface PluginProperty {
	type: ProviderPropType;
	value: GValue;
}

// g_dbus_gvariant_to_gvalue (gio/gdbusutils.c), for a remote event value
// that arrives on org.xfce.Panel.PluginEvent.
export function gvalueFromVariant(variant: Variant): GValue {
	const { signature, value } = variant;
	switch (signature) {
		case 'b': return { type: 'boolean', value: value === true };
		case 'y': return { type: 'uchar', value: Number(value) };
		case 'n': case 'i': case 'h': return { type: 'int', value: Number(value) };
		case 'q': case 'u': return { type: 'uint', value: Number(value) };
		case 'x': return { type: 'int64', value: BigInt.asIntN(64, BigInt(value as bigint | number)) };
		case 't': return { type: 'uint64', value: BigInt.asUintN(64, BigInt(value as bigint | number)) };
		case 'd': return { type: 'double', value: Number(value) };
		case 's': case 'o': case 'g': return { type: 'string', value: String(value) };
		case 'ay': {
			// a bytestring, up to its first nul
			const bytes = value as ArrayLike<number>;
			let text = '';
			for (let i = 0; i < bytes.length && bytes[i] !== 0; i++) text += String.fromCharCode(bytes[i]);
			return { type: 'string', value: text };
		}
		case 'as': case 'ao': return { type: 'strv', value: (value as unknown[]).map(String) };
		default: return { type: 'variant', value: variant };
	}
}

// What the panel module tells the wrapper about the plugin
// (panel_module_get_name, _get_filename, _get_display_name,
// _get_comment and _get_api).
export interface PanelModuleInfo {
	name: string;
	filename: string;
	displayName: string;
	comment: string;
	api: string;
}

export interface ExternalTimer { cancel(): void }

// GLib main loop sources the external plugin uses.
export interface ExternalScheduler {
	// g_timeout_add_full: the callback runs again while it returns true
	timeout(ms: number, callback: () => boolean): ExternalTimer;
	// g_idle_add_full (G_PRIORITY_HIGH)
	idle(callback: () => void): ExternalTimer;
	// monotonic seconds, for g_timer_elapsed
	now(): number;
}

export const defaultScheduler: ExternalScheduler = {
	timeout(ms, callback) {
		let handle: ReturnType<typeof setTimeout> | undefined;
		const run = () => { handle = callback() ? setTimeout(run, ms) : undefined; };
		handle = setTimeout(run, ms);
		return { cancel() { if (handle !== undefined) clearTimeout(handle); handle = undefined; } };
	},
	idle(callback) {
		const handle = setTimeout(callback, 0);
		return { cancel() { clearTimeout(handle); } };
	},
	now: () => performance.now() / 1000,
};

// The parts of the panel and the platform the external plugin calls.
export interface ExternalPluginHost {
	// launcher.spawn: the guest pid of the started program
	spawn(argv: string[]): Promise<number>;
	// launcher.waitForExit: the raw POSIX wait status
	waitForExit(pid: number): Promise<number>;
	// processes.signal
	kill(pid: number, signal: number): Promise<void>;
	// xfce_panel_plugin_provider_emit_signal, which the panel application
	// handles (panel_application_plugin_provider_signal)
	emitProviderSignal(signal: ProviderSignal): void;
	// panel_window_set_provider_info (window, external, FALSE)
	setProviderInfo(): void;
	// panel_plugin_external_child_ask_restart_dialog on the panel window:
	// true for Execute, false for Remove
	askRestart(primary: string, secondary: string): Promise<boolean>;
	// panel_debug_has_domain (PANEL_DEBUG_GDB or PANEL_DEBUG_VALGRIND)
	hasDebugDomain?(domain: 'gdb' | 'valgrind'): boolean;
	// g_find_program_in_path
	findProgramInPath?(program: string): Promise<string | null>;
	// g_get_tmp_dir
	tmpDir?: string;
	// panel_debug (PANEL_DEBUG_EXTERNAL, ...)
	debug?(message: string): void;
	// g_message, g_warning and g_critical
	message?(message: string): void;
	warning?(message: string): void;
	critical?(message: string): void;
}

// What the external plugin reads of its slot and panel window: the
// allocation of the plugin in the panel window, the panel window's root
// origin (gdk_window_get_origin, null while unrealized), its visibility,
// the monitor index the plugin is on and the number of monitors.
export interface ExternalPanelWindow {
	allocation: { x: number; y: number; width: number; height: number };
	origin: { x: number; y: number } | null;
	visible: boolean;
	monitor: number | null;
	monitors: number;
}

export abstract class PanelPluginExternal implements PanelCoreProvider {
	// PROP_MODULE, PROP_UNIQUE_ID and PROP_ARGUMENTS, all construct-only
	readonly module: PanelModuleInfo;
	readonly uniqueId: number;
	readonly arguments: readonly string[] | null;
	protected readonly host: ExternalPluginHost;
	protected readonly scheduler: ExternalScheduler;

	private embedded = false;
	private queue: PluginProperty[] = [];
	private restartTimer: number | null = null;
	private pid = 0;
	private watchId = 0;
	private watchSerial = 0;
	private spawnTimeout: ExternalTimer | null = null;
	private realized = false;
	private sensitive = true;
	private disposed = false;
	// the GtkOrientable of the GtkBox, oriented with the panel
	orientation: 'horizontal' | 'vertical' = 'horizontal';

	// panel_plugin_external_class_init and panel_plugin_external_init
	constructor(module: PanelModuleInfo, uniqueId: number, args: readonly string[] | null, host: ExternalPluginHost, scheduler: ExternalScheduler = defaultScheduler) {
		this.module = module;
		this.uniqueId = uniqueId;
		this.arguments = args;
		this.host = host;
		this.scheduler = scheduler;
	}

	// PanelPluginExternalClass virtual functions
	protected abstract setPropertiesImpl(properties: readonly PluginProperty[]): void;
	protected abstract getArgv(args: readonly string[] | null): string[] | null;
	protected abstract spawnImpl(argv: string[]): Promise<number>;
	protected abstract remoteEventImpl(name: string, value: GValue | null): { handled: boolean; handle: number };
	protected abstract getShowConfigureImpl(): boolean;
	protected abstract getShowAboutImpl(): boolean;
	protected abstract setBackgroundColorImpl(color: Rgba | null): void;
	protected abstract setBackgroundImageImpl(image: string | null): void;
	protected abstract setGeometryImpl(window: ExternalPanelWindow): void;
	protected abstract pointerIsOutsideImpl(): Promise<boolean>;

	isRealized(): boolean { return this.realized; }
	isDisposed(): boolean { return this.disposed; }

	// panel_plugin_external_finalize
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.debug('plugin is being finalized');
		this.spawnTimeout?.cancel();
		this.spawnTimeout = null;
		// remove the child watch; the pending waitForExit still reaps the
		// child, so no zombie is left
		this.watchId = 0;
		this.queue = [];
		this.restartTimer = null;
	}

	// panel_plugin_external_realize
	realize(): void {
		if (this.realized || this.disposed) return;
		this.realized = true;
		if (this.pid === 0) {
			if (this.spawnTimeout !== null) { this.spawnTimeout.cancel(); this.spawnTimeout = null; }
			void this.childSpawn();
		} else {
			// the child was asked to quit during unrealize and there is
			// still an pid, so wait for the child to quit and then
			// spawn it again
			this.childRespawnSchedule();
		}
	}

	// panel_plugin_external_unrealize
	unrealize(): void {
		if (!this.realized) return;
		// ask the child to quit
		if (this.pid !== 0) {
			if (this.embedded) this.queueAddAction(ProviderPropType.ActionQuit);
			else this.signalChild(this.pid, SIGTERM);
		}
		this.debug('plugin unrealized; quitting child');
		this.realized = false;
	}

	// the texts of panel_plugin_external_child_ask_restart_dialog
	static askRestartTexts(pluginName: string): [string, string] {
		return [
			'Plugin "' + pluginName + '" unexpectedly left the panel, do you want to restart it?',
			'The plugin restarted more than once in the last ' + PANEL_PLUGIN_AUTO_RESTART + ' seconds. If you press Execute the panel will try to restart the plugin otherwise it will be permanently removed from the panel.',
		];
	}

	// panel_plugin_external_remove
	private remove(): void {
		// cleanup the plugin configuration (in PanelApplication) and destroy 'external'
		this.host.emitProviderSignal(ProviderSignal.RemovePlugin);
	}

	// panel_plugin_external_child_ask_restart
	private async childAskRestart(): Promise<boolean> {
		if (this.restartTimer === null || this.scheduler.now() - this.restartTimer > PANEL_PLUGIN_AUTO_RESTART) {
			this.host.message?.('Plugin ' + this.module.name + '-' + this.uniqueId + ' has been automatically restarted after crash.');
		} else {
			const [primary, secondary] = PanelPluginExternal.askRestartTexts(this.module.displayName);
			if (!await this.host.askRestart(primary, secondary)) {
				// remove the child watch; the pending waitForExit reaps the child
				this.watchId = 0;
				// delay this until we get out of any other idle func, as this triggers the
				// finalization of 'external'
				this.scheduler.idle(() => this.remove());
				return false;
			}
		}
		// create or reset the restart timer
		this.restartTimer = this.scheduler.now();
		return true;
	}

	// panel_plugin_external_child_spawn
	private async childSpawn(): Promise<void> {
		if (!this.realized) return;
		// set plugin specific arguments
		let argv = this.getArgv(this.arguments);
		if (argv === null) return;
		// check debugging state
		const gdb = this.host.hasDebugDomain?.('gdb') === true, valgrind = this.host.hasDebugDomain?.('valgrind') === true;
		if (gdb || valgrind) {
			const timestamp = Math.trunc(Date.now() / 1000), tmp = this.host.tmpDir ?? '/tmp';
			let prefix: string[] | null = null, program: string | null = null;
			if (gdb) {
				program = await this.host.findProgramInPath?.('gdb') ?? null;
				if (program !== null) prefix = [program, '-batch',
					'-ex', 'set logging file ' + tmp + '/' + timestamp + '_gdb_' + this.module.name + '_' + argv[PluginArgv.UniqueId] + '.log',
					'-ex', 'set logging on', '-ex', 'set pagination off', '-ex', 'set logging redirect on',
					'-ex', 'run', '-ex', 'backtrace full', '-ex', 'info registers', '-args'];
			} else {
				program = await this.host.findProgramInPath?.('valgrind') ?? null;
				if (program !== null) prefix = [program,
					'--log-file=' + tmp + '/' + timestamp + '_valgrind_' + this.module.name + '_' + argv[PluginArgv.UniqueId] + '.log',
					'--leak-check=full', '--show-reachable=yes', '-v'];
			}
			if (prefix === null) {
				this.debug('Failed to run the plugin in ' + program + ': debugger not found');
				return;
			}
			argv = [...prefix, ...argv];
			if (!this.realized) return;
		}
		// spawn the proccess
		let pid = 0, error: unknown;
		try { pid = await this.spawnImpl(argv); } catch (e) { error = e; }
		this.debug('child spawned; pid=' + pid + ', argc=' + argv.length);
		if (error === undefined && pid > 0) {
			// watch the child
			this.pid = pid;
			const id = ++this.watchSerial;
			this.watchId = id;
			this.host.waitForExit(pid).then(
				status => { if (this.watchId === id) { this.watchId = 0; void this.childWatch(pid, status); } },
				reason => { if (this.watchId === id) this.host.warning?.('Child watch of ' + this.module.name + '-' + this.uniqueId + ' failed: ' + String(reason)); },
			);
			// g_spawn_async returns the pid at once, so an unrealize or
			// finalize during the asynchronous spawn missed this child: quit
			// it the way unrealize does
			if (!this.realized || this.disposed) this.signalChild(pid, SIGTERM);
		} else {
			this.host.critical?.('Failed to spawn the xfce4-panel-wrapper: ' + (error instanceof Error ? error.message : String(error ?? 'no pid')));
		}
	}

	private signalChild(pid: number, signal: number): void {
		void this.host.kill(pid, signal).catch(error => this.host.warning?.('Failed to send signal ' + signal + ' to ' + pid + ': ' + String(error)));
	}

	// panel_plugin_external_child_respawn
	private childRespawn(): boolean {
		// abort startup if the plugin is not realized
		if (!this.realized) return false;
		// delay startup if the old child is still embedded
		if (this.embedded || this.pid !== 0) {
			this.debug('still a child embedded, respawn delayed');
			return true;
		}
		this.queue = [];
		this.host.setProviderInfo();
		void this.childSpawn();
		// stop timeout
		return false;
	}

	// panel_plugin_external_child_respawn_schedule. The reset of
	// spawnTimeout when the callback stops is the timer's destroy notify,
	// panel_plugin_external_child_respawn_destroyed.
	private childRespawnSchedule(): void {
		if (this.spawnTimeout !== null) return;
		this.debug('scheduled a respawn of the child');
		// schedule a restart timeout
		this.spawnTimeout = this.scheduler.timeout(100, () => {
			const again = this.childRespawn();
			if (!again) this.spawnTimeout = null;
			return again;
		});
	}

	// panel_plugin_external_child_watch. The reset of watchId before it runs
	// is the watch's destroy notify, panel_plugin_external_child_watch_destroyed.
	private async childWatch(pid: number, status: number): Promise<void> {
		if (this.disposed || this.pid !== pid) return;
		let autoRestart = false;
		// reset the pid, it can't be embedded as well
		this.pid = 0;
		this.setEmbedded(false);
		this.debug('child exited with status ' + status);
		if (wIfExited(status)) {
			// extract our return value from the status
			switch (wExitStatus(status)) {
				case PluginExit.Success:
					// normal exit, do not try to restart
					return;
				case PluginExit.SuccessAndRestart:
					// the panel asked for a restart, so do not bother the user
					autoRestart = true;
					break;
				case PluginExit.Failure:
					// do nothing, maybe we try to restart
					break;
				case PluginExit.ArgumentsFailed:
				case PluginExit.PreinitFailed:
				case PluginExit.CheckFailed:
				case PluginExit.NoProvider:
					this.host.warning?.('Plugin ' + this.module.name + '-' + this.uniqueId + ' exited with status ' + wExitStatus(status) + ', removing from panel configuration');
					// delay this until we get out of any other idle func, as this triggers the
					// finalization of 'external'
					this.scheduler.idle(() => this.remove());
					return;
			}
		} else if (wIfSignaled(status)) {
			// the panel asked for a restart, so do not bother the user
			if (wTermSig(status) === SIGUSR1) autoRestart = true;
		}
		if (this.realized && (autoRestart || await this.childAskRestart())) this.childRespawnSchedule();
	}

	// panel_plugin_external_queue_send_to_child
	private queueSendToChild(): void {
		if (this.queue.length === 0) return;
		const queue = this.queue;
		this.queue = [];
		this.setPropertiesImpl(queue);
	}

	// panel_plugin_external_get_name
	getName(): string { return this.module.name; }

	// panel_plugin_external_get_unique_id
	getUniqueId(): number { return this.uniqueId; }

	// panel_plugin_external_hidden_event
	hiddenEvent(hidden: boolean): void { this.queueAdd(ProviderPropType.EventHidden, { type: 'boolean', value: hidden }); }
	// xfce_panel_plugin_provider_emit_hidden_event, the name the panel window's
	// provider interface (panel-window.ts PanelPluginProvider) calls
	emitHiddenEvent(hidden: boolean): void { this.hiddenEvent(hidden); }
	// PANEL_IS_PLUGIN_EXTERNAL for the panel window's provider interface
	get external(): PanelPluginExternal { return this; }

	// panel_plugin_external_set_size
	setSize(size: number): void { this.queueAdd(ProviderPropType.SetSize, { type: 'int', value: size }); }

	// panel_plugin_external_set_icon_size
	setIconSize(iconSize: number): void { this.queueAdd(ProviderPropType.SetIconSize, { type: 'int', value: iconSize }); }

	// panel_plugin_external_set_dark_mode
	setDarkMode(darkMode: boolean): void { this.queueAdd(ProviderPropType.SetDarkMode, { type: 'boolean', value: darkMode }); }

	// panel_plugin_external_set_mode
	setMode(mode: ExternalPluginMode): void {
		// PluginExternal is a GtkBox since 4.19.0 so it must be oriented with the panel to not
		// allow the remote plug to expand in the wrong direction
		this.orientation = mode === ExternalPluginMode.Horizontal ? 'horizontal' : 'vertical';
		this.queueAdd(ProviderPropType.SetMode, { type: 'int', value: mode });
	}

	// panel_plugin_external_set_nrows
	setNrows(rows: number): void { this.queueAdd(ProviderPropType.SetNrows, { type: 'int', value: rows }); }

	// panel_plugin_external_set_screen_position
	setScreenPosition(position: number): void { this.queueAdd(ProviderPropType.SetScreenPosition, { type: 'int', value: position }); }

	// panel_plugin_external_save
	save(): void { this.queueAddAction(ProviderPropType.ActionSave); }

	// panel_plugin_external_get_show_configure
	getShowConfigure(): boolean { return this.getShowConfigureImpl(); }

	// panel_plugin_external_show_configure
	showConfigure(): void { this.queueAddAction(ProviderPropType.ActionShowConfigure); }

	// panel_plugin_external_get_show_about
	getShowAbout(): boolean { return this.getShowAboutImpl(); }

	// panel_plugin_external_show_about
	showAbout(): void { this.queueAddAction(ProviderPropType.ActionShowAbout); }

	// panel_plugin_external_removed
	removed(): void { this.queueAddAction(ProviderPropType.ActionRemoved); }

	// panel_plugin_external_remote_event. The value arrives as the variant the
	// D-Bus service received; g_dbus_gvariant_to_gvalue made it a GValue.
	remoteEvent(name: string, value: Variant | null, handle?: { value: number }): boolean {
		const result = this.remoteEventImpl(name, value === null ? null : gvalueFromVariant(value));
		if (handle) handle.value = result.handle;
		return result.handled;
	}

	// panel_plugin_external_set_locked
	setLocked(locked: boolean): void { this.queueAdd(ProviderPropType.SetLocked, { type: 'boolean', value: locked }); }

	// panel_plugin_external_ask_remove
	askRemove(): void { this.queueAddAction(ProviderPropType.ActionAskRemove); }

	// panel_plugin_external_set_sensitive, the notify::sensitive handler that
	// passes gtk_widget_set_sensitive () on the plugin to the remote window
	setSensitive(sensitive: boolean): void {
		if (this.sensitive === sensitive) return;
		this.sensitive = sensitive;
		this.queueAdd(ProviderPropType.SetSensitive, { type: 'boolean', value: sensitive });
	}
	isSensitive(): boolean { return this.sensitive; }

	// panel_plugin_external_queue_add. The queue is kept in send order, where
	// upstream prepends and reverses before sending.
	queueAdd(type: ProviderPropType, value: GValue): void {
		this.queue.push({ type, value: { ...value } as GValue });
		if (this.embedded) this.queueSendToChild();
	}

	// panel_plugin_external_queue_add_action
	queueAddAction(type: ProviderPropType): void {
		// add to queue with noop boolean
		this.queueAdd(type, { type: 'boolean', value: false });
	}

	queuedProperties(): readonly PluginProperty[] { return this.queue; }

	// panel_plugin_external_restart
	restart(): void {
		if (this.pid === 0) return;
		this.debug('child asked to restart; pid=' + this.pid);
		this.queue = [];
		if (this.embedded) this.queueAddAction(ProviderPropType.ActionQuitForRestart);
		else this.signalChild(this.pid, SIGUSR1);
	}

	// panel_plugin_external_set_opacity
	setOpacity(opacity: number): void { this.queueAdd(ProviderPropType.SetOpacity, { type: 'double', value: opacity }); }

	// panel_plugin_external_set_background_color
	setBackgroundColor(color: Rgba | null): void { this.setBackgroundColorImpl(color); }

	// panel_plugin_external_set_background_image
	setBackgroundImage(image: string | null): void { this.setBackgroundImageImpl(image); }

	// panel_plugin_external_set_geometry
	setGeometry(window: ExternalPanelWindow): void { this.setGeometryImpl(window); }

	// panel_plugin_external_pointer_is_outside
	async pointerIsOutside(): Promise<boolean> {
		if (!this.embedded) return true;
		return this.pointerIsOutsideImpl();
	}

	// panel_plugin_external_get_embedded
	getEmbedded(): boolean { return this.embedded; }

	// panel_plugin_external_set_embedded
	setEmbedded(embedded: boolean): void {
		if (this.embedded === embedded) return;
		this.embedded = embedded;
		if (embedded) {
			this.debug('child is embedded; ' + this.queue.length + ' properties in queue');
			// send queue to wrapper
			this.queueSendToChild();
		} else {
			this.debug('child is unembedded');
		}
	}

	// panel_plugin_external_get_pid
	getPid(): number { return this.pid; }

	protected debug(message: string): void {
		this.host.debug?.(this.module.name + '-' + this.uniqueId + ': ' + message);
	}
}
