// xfce4-appfinder src/main.c and appfinder-gdbus.c, 1ce6be94.
// Registry descriptor: the service owner and its window run as a native
// port; --help, --version, option errors and --quit run as a kernel CLI
// process like main () returning before gtk_main. The host gives one view
// per instance, so extra windows (/single-window=false, --disable-server)
// are non-unique instances beside the service.
import type { NativePortDescriptor, NativePortHost, NativePortContext } from '../../vgtk/platform/nativePorts';
import type { NativeCliDescriptor } from '../../vgtk/platform/cli';
import type { CloneValue, ProgramMessage } from '../../vgtk';
import { createWorker } from './appfinder.worker';
import { createView, createPreferencesView } from './appfinder.view';
import { parseLaunch } from './appfinder-options';
import { renderAppfinderCli } from './appfinder-cli';
export { parseLaunch } from './appfinder-options';

const service = 'org.xfce.Appfinder';
// The keyed view (NativePortHost.openKeyedView) of the preferences dialog.
const preferencesKey = 'preferences';
const objectPath = '/org/xfce/Appfinder';
const methods = {
	OpenWindow: { inSignature: 'bs', outSignature: '' },
	ToggleWindow: { inSignature: 'bs', outSignature: '' },
	Quit: { inSignature: '', outSignature: '' },
};
const introspectionXml = '<node><interface name="org.xfce.Appfinder">' +
	'<method name="OpenWindow"><arg type="b" name="expanded" direction="in"/><arg type="s" name="startup-id" direction="in"/></method>' +
	'<method name="ToggleWindow"><arg type="b" name="expanded" direction="in"/><arg type="s" name="startup-id" direction="in"/></method>' +
	'<method name="Quit"/></interface></node>';


// main.c keeps one process with a windows list. Here each window beyond the
// service's own is a non-unique instance (its own worker, no bus name), so
// the descriptor needs the count and the two settings that decide whether
// appfinder_window_open presents the first window or makes another.
let openWindows = 0;
let singleWindow = true;
let enableService = true;
const windowsReuse = () => openWindows === 0 || (enableService && singleWindow);

async function start(host: NativePortHost, context: NativePortContext) {
	const initial = parseLaunch(context.argv);
	if (initial.version || initial.help) throw Error('Appfinder CLI output requires a kernel invocation');
	// Only the singleton instance is the D-Bus service; --disable-server and
	// the extra windows of /single-window=false are not (service_owner FALSE).
	const serviceOwner = context.instanceId === port.id;
	let effects: Promise<void> = Promise.resolve();
	let active = true;
	let windowOpen = false;
	let expanded = true;
	let stateWatch: (() => void) | undefined;
	let preferencesOpen = false;
	const closePreferences = async () => {
		if (!preferencesOpen) return;
		preferencesOpen = false;
		await host.closeKeyedView?.(preferencesKey);
	};
	const windowClosed = () => {
		if (windowOpen) openWindows--;
		windowOpen = false;
		stateWatch?.();
		stateWatch = undefined;
	};
	// xfce_appfinder_window_window_state_event: the collapsed window refuses
	// maximize (unmaximize, then /last/window-width by 80) and fullscreen.
	let checkWindowState: (() => void) | undefined;
	const watchWindow = (id: string | undefined) => {
		stateWatch?.();
		stateWatch = undefined;
		checkWindowState = undefined;
		if (!id) return;
		const windows = context.services.windows;
		let correcting = false;
		let stopped = false;
		const check = () => {
			if (stopped || correcting || expanded || !active || !windowOpen) return;
			const state = windows.list().find(window => window.id === id);
			if (!state || (!state.maximized && !state.fullscreen)) return;
			correcting = true;
			void (async () => {
				// Exit fullscreen before restoring maximized geometry, so
				// the fullscreen restore does not reapply the larger bounds.
				if (state.fullscreen) await windows.unfullscreen(id);
				if (stopped || expanded || !active) return;
				if (state.maximized) {
					await windows.unmaximize(id);
					if (!stopped && !expanded && active) await receive({ type: 'collapsed-resize' });
				}
			})().catch(error => console.warn(error)).finally(() => { correcting = false; });
		};
		const unsubscribe = windows.subscribe(event => {
			if ((event.type === 'added' || event.type === 'changed') && event.window.id === id) check();
		});
		stateWatch = () => { stopped = true; unsubscribe(); checkWindowState = undefined; };
		checkWindowState = check;
		check();
	};
	const send = (type: string, payload?: CloneValue) => {
		effects = effects.catch(() => {}).then(async () => {
			if (!active) return;
			if (type === 'open') {
				const options = payload as { expanded: boolean; width: number; height: number; position: 'center' | 'none' };
				if (!windowOpen) openWindows++;
				windowOpen = true;
				expanded = options.expanded;
				watchWindow(await host.openView({ title: 'Application Finder', width: options.width, height: options.height, position: options.position }));
			} else if (type === 'state') {
				expanded = (payload as { expanded: boolean }).expanded;
				checkWindowState?.();
			} else if (type === 'close') {
				windowClosed();
				await host.closeView();
				return;
			} else if (type === 'preferences') {
				// xfce_appfinder_preferences_show: the dialog is its own
				// toplevel of this process (no transient parent), created once
				// and presented on later calls; it outlives the window that
				// opened it while the process runs.
				const kind = (payload as { kind?: string } | undefined)?.kind;
				if (kind === 'open') {
					if (!host.openKeyedView) throw Error('Appfinder preferences need keyed native views');
					await host.openKeyedView(preferencesKey, { title: 'Application Finder', width: 385, height: 425 });
					preferencesOpen = true;
				}
				if (preferencesOpen) context.sendView?.(preferencesKey, type, payload);
				return;
			}
			context.send(type, payload);
		});
		// attach rejection handler immediately; receive/launch also await effects.
		void effects.catch(() => {});
	};
	const bus = context.services.bus;
	// appfinder_window_open and appfinder_window_destroyed read these with
	// TRUE defaults.
	const channel = context.services.xfconf.channel('xfce4-appfinder');
	const readFlags = async () => {
		const [sw, es] = await Promise.all([
			channel.getProperty('/single-window', true),
			channel.getProperty('/enable-service', true),
		]);
		singleWindow = sw !== false;
		enableService = es !== false;
	};
	const [worker] = await Promise.all([
		createWorker({ ...context, send }),
		serviceOwner ? readFlags() : Promise.resolve(),
	]);
	let watch = 0;
	if (serviceOwner) {
		watch = channel.connect('property-changed', (_, path) => {
			if (path === '/single-window' || path === '/enable-service') void readFlags().catch(() => {});
		});
	}
	let unexport: (() => void) | undefined;
	let owned = false;
	let serial: Promise<void> = Promise.resolve();
	const receive = (message: ProgramMessage): Promise<void> => {
		const next = serial.then(async () => {
			if (!active) return;
			await worker.receive(message);
			await effects;
		});
		serial = next.catch(() => {});
		return next;
	};
	const openWindow = (expanded: boolean, toggle = false) => receive({ type: 'open', payload: { expanded, toggle } });
	// gtk_main_quit (--quit, Quit, the last window of a process that does not
	// keep running) destroys the preferences dialog with every window.
	const quitPreferences = async () => {
		if (!preferencesOpen) return;
		await receive({ type: 'preferences-close' });
		await closePreferences();
	};
	const receiveView = async (key: string, message: ProgramMessage) => {
		if (key !== preferencesKey) return;
		await receive(message);
		// The dialog's own close (Close, Escape) ends its view.
		if (message.type === 'preferences-close') await closePreferences();
	};
	const keyedViewClosed = async (key: string) => {
		if (key !== preferencesKey || !preferencesOpen) return;
		preferencesOpen = false;
		await receive({ type: 'preferences-close' });
	};
	const launch = async (argv: readonly string[]) => {
		const options = parseLaunch(argv);
		if (options.version || options.help) throw Error('Appfinder CLI output requires a kernel invocation');
		if (options.quit) { await receive({ type: 'close' }); await quitPreferences(); }
		else if (!options.daemon) await openWindow(options.expanded, options.toggle);
	};
	async function dispose() {
		if (!active) return;
		active = false;
		windowClosed();
		if (watch) channel.disconnect(watch);
		unexport?.();
		try {
			worker.dispose?.();
			await serial;
			await effects.catch(() => {});
		} finally {
			if (owned) await bus.releaseName(service);
		}
	}
	try {
		if (!serviceOwner) {
			await launch(context.argv);
			return {
				receive, launch, receiveView, keyedViewClosed,
				// gtk_main_quit when the last window of a non-service process goes
				closePolicy: 'dispose' as const,
				async beforeClose(geometry: { width: number; height: number; maximized: boolean; fullscreen: boolean }) {
					await receive({ type: 'configure', payload: { width: geometry.width, height: geometry.height, unmap: true } });
					await receive({ type: 'view-closed' });
					windowClosed();
					await quitPreferences();
				},
				dispose,
			};
		}
		unexport = bus.exportObject(objectPath, service, {
			OpenWindow: async args => { await openWindow(args[0] === true); return []; },
			ToggleWindow: async args => { await openWindow(args[0] === true, true); return []; },
			Quit: async () => {
				// appfinder_gdbus_method_call QUIT: g_printerr, then gtk_main_quit
				// destroys every window.
				console.error('xfce4-appfinder: Forced to quit.');
				await receive({ type: 'close' });
				await quitPreferences();
				return [];
			},
		}, { methods, introspectionXml });
		await bus.requestName(service);
		owned = true;
		await launch(context.argv);
	} catch (error) {
		await dispose();
		throw error;
	}
	return {
		receive,
		launch,
		receiveView,
		keyedViewClosed,
		// appfinder_window_destroyed: the service quits after its last window
		// when the user turned /enable-service off.
		get closePolicy() { return enableService ? 'keep-running' as const : 'dispose' as const; },
		async beforeClose(geometry: { width: number; height: number; maximized: boolean; fullscreen: boolean }) {
			// xfce_appfinder_window_unmap stores gtk_window_get_size whatever
			// the window state.
			await receive({ type: 'configure', payload: { width: geometry.width, height: geometry.height, unmap: true } });
			await receive({ type: 'view-closed' });
			windowClosed();
			// With the service kept running the dialog stays open and the
			// next window's Preferences button presents it again.
			if (!enableService) await quitPreferences();
		},
		dispose,
	};
}

const encoder = new TextEncoder();

// main (): GOption errors, --help and --version print and return before
// any D-Bus or window work; --quit returns appfinder_gdbus_action (QUIT).
const cli: NativeCliDescriptor = {
	names: ['xfce4-appfinder', 'xfrun4'],
	matches(argv) {
		try {
			const options = parseLaunch(argv);
			return options.help !== undefined || options.version || options.quit;
		} catch {
			return true;
		}
	},
	async run(io, services) {
		const output = renderAppfinderCli(io.argv);
		if (output) {
			if (output.stdout) await io.stdout(encoder.encode(output.stdout));
			if (output.stderr) await io.stderr(encoder.encode(output.stderr));
			return { code: output.code };
		}
		// g_dbus_connection_call_sync on a name without an owner fails, and
		// main returns EXIT_FAILURE without a message. Ask the bus first so
		// the call cannot start this port on demand.
		try {
			const [owned] = await services.bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner', 's', [service]);
			if (owned !== true) return { code: 1 };
			await services.bus.call(service, objectPath, service, 'Quit', '', []);
			return { code: 0 };
		} catch {
			return { code: 1 };
		}
	},
};

export const port: NativePortDescriptor = {
	id: 'appfinder',
	replaces: ['xfce4-appfinder', 'xfrun4'],
	busNames: [service],
	startup: 'on-demand',
	closePolicy: 'keep-running',
	view: context => context.id.endsWith('#' + preferencesKey) ? createPreferencesView(context) : createView(context),
	cli,
	// --disable-server never uses or becomes the service, and with
	// /single-window off (or /enable-service off) another window opens
	// beside an open one.
	nonUnique: argv => {
		try {
			return parseLaunch(argv).disableServer || !windowsReuse();
		} catch {
			return false;
		}
	},
	start,
};
export default port;
