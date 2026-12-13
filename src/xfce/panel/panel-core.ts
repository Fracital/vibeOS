// xfce4-panel e801d6e2, the worker side of panel/main.c: it creates the module
// factory, the PanelApplication and the D-Bus service target, and implements
// PanelApplicationHost over the worker context. Dialogs that upstream runs with
// gtk_dialog_run are 'core-dialog' requests to the view, answered by
// 'core-dialog-response'; port-service.ts delivers those answers outside its
// serialized queue, as gtk_dialog_run keeps the main loop running.
import type { CloneValue, ProgramMessage, WorkerContext } from '../../vgtk/index.ts';
import type { Variant, XfconfChannel } from '../../vgtk/platform/index.ts';
import {
	PanelApplication, ProviderSignal, SAVE_EVERYTHING, shellParseArgv, dropTargetNames,
	type PanelApplicationHost, type PanelConfiguration,
} from './panel-application.ts';
import { PanelModuleFactory, panelDataFiles } from './panel-module-factory.ts';
import { PanelModuleRunMode, type PanelCoreProvider, type PanelPluginConstructors } from './panel-module.ts';
import { wasmStaticPlugins } from './panel-module-static.ts';
import { PanelDBusService, type PanelDBusServiceTarget } from './panel-dbus-service.ts';
import { panelDialogsAboutModel, panelDialogsChoosePanel, panelDialogsShowAboutEmailHook, removePluginDialogText } from './panel-dialogs.ts';
import { panelUtilsShowHelp } from './panel-utils.ts';
import { panelDebugSetup } from './panel-debug.ts';
import type { CoreDialogRequest } from './panel-dialogs.view.ts';

// what the core needs from the worker that owns the plugin models
export interface PanelCoreWorker {
	// the in-process plugin's remote_event: whether it handled the event
	remoteEvent(plugin: { id: number; name: string }, name: string, value: unknown): boolean;
	// xfce_panel_plugin_provider_save and _removed of the in-process plugin
	save(id: number): void | Promise<void>;
	removed(id: number): void | Promise<void>;
	// panel_preferences_dialog_show_from_id and panel_item_dialog_show_from_id
	showDialog(kind: 'preferences' | 'items', panelId: number): void;
	// panel_dbus_service_exit_panel's gtk_main_quit, with the restart flag
	quit(restart: boolean): void;
	// xfce_session_client_get () when connected
	sessionClient?(): { requestShutdown(): Promise<void> } | null;
}

type DialogRequest = CoreDialogRequest extends infer R ? R extends { request: number } ? Omit<R, 'request'> : never : never;

export class PanelCore {
	readonly application: PanelApplication;
	readonly dbus: PanelDBusTarget;
	private nextRequest = 1;
	private readonly pending = new Map<number, { dialog: CloneValue; resolve(value: unknown): void; changed?(active: number): void; link?(uri: string): void }>();
	private loaded = false;
	// panel_application_load as it runs: a reload of the configuration waits
	// for it, since syncWindows inserting the plugins load_real has not reached
	// yet made a unique plugin (Applications Menu, Clock) unusable for
	// load_real, whose failure dialog then ended the panel (all-JS train,
	// one boot in six, 2026-12-01)
	private loading?: Promise<void>;
	private disposed = false;
	// the plugins whose module the JS panel cannot run, set by checkLoad
	private failedIds = new Set<number>();

	private constructor(private readonly ctx: WorkerContext, readonly channel: XfconfChannel, readonly factory: PanelModuleFactory, readonly worker: PanelCoreWorker) {
		const constructors: PanelPluginConstructors = {
			internal: (module, uniqueId) => this.inProcessProvider(module.name, uniqueId),
			// panel_plugin_external_wrapper_new: the external area's worker
			// externals run the plugin, and checkLoad refused the ones it cannot
			external: (module, uniqueId) => this.inProcessProvider(module.name, uniqueId),
		};
		this.application = new PanelApplication(channel, factory, this.host(), constructors);
		this.dbus = new PanelDBusTarget(this);
	}

	static async create(ctx: WorkerContext, channel: XfconfChannel, worker: PanelCoreWorker): Promise<PanelCore> {
		const fs = ctx.services.fs as WorkerContext['services']['fs'] | undefined;
		// panel_debug reads PANEL_DEBUG of the panel process
		panelDebugSetup(ctx.services.env ?? {});
		const factory = await new PanelModuleFactory(panelDataFiles(fs), ctx.services.env ?? {}).init();
		const core = new PanelCore(ctx, channel, factory, worker);
		await core.application.init();
		return core;
	}

	// the provider of an in-process plugin: name and unique id, and its remote
	// events, save and removed calls go to the worker's plugin model
	private inProcessProvider(name: string, uniqueId: number): PanelCoreProvider {
		return {
			getName: () => name,
			getUniqueId: () => uniqueId,
			remoteEvent: (event, value) => this.worker.remoteEvent({ id: uniqueId, name }, event, value === null ? null : value.value),
			save: () => { void Promise.resolve(this.worker.save(uniqueId)).catch(error => this.error(error)); },
			removed: () => { void Promise.resolve(this.worker.removed(uniqueId)).catch(error => this.error(error)); },
		};
	}

	private error(error: unknown): void {
		if (!this.disposed) this.ctx.send('error', String(error));
	}

	private request<T>(dialog: DialogRequest, extra: { changed?(active: number): void; link?(uri: string): void } = {}): Promise<T> {
		const request = this.nextRequest++;
		return new Promise<T>(resolve => {
			if (this.disposed) { resolve(undefined as T); return; }
			const payload = { ...dialog, request } as unknown as CloneValue;
			this.pending.set(request, { dialog: payload, resolve: value => resolve(value as T), ...extra });
			this.ctx.send('core-dialog', payload);
		});
	}

	private host(): PanelApplicationHost {
		const services = this.ctx.services;
		return {
			env: services.env ?? {},
			showError: (primary, message) => { void this.request({ kind: 'error', primary, message }); },
			confirm: async (iconName, stockLabel, text, primary) => await this.request<boolean>({ kind: 'confirm', iconName, stockLabel, text, primary }) === true,
			removePluginDialog: async (_windowId, pluginName) => await this.request<boolean>({ kind: 'remove-plugin', ...removePluginDialogText(pluginName) }) === true,
			choosePanel: application => panelDialogsChoosePanel(application, (rows, changed) =>
				this.request<{ ok: boolean; active: number }>({ kind: 'choose-panel', rows }, { changed }).then(result => result ?? { ok: false, active: -1 })),
			showPreferences: windowId => this.worker.showDialog('preferences', windowId),
			showItems: windowId => this.worker.showDialog('items', windowId),
			showAbout: () => { void this.showAbout(); },
			showHelp: (page, offset) => {
				void panelUtilsShowHelp({
					env: services.env ?? {},
					readText: async path => { try { return new TextDecoder().decode(await services.fs.readFile(path)); } catch { return null; } },
					confirm: async (primary, text) => await this.request<boolean>({ kind: 'confirm', iconName: 'dialog-question', stockLabel: '_Read Online', text, primary }) === true,
					openUri: uri => services.launcher.openUri(uri),
				}, page, offset).catch(error => this.error(error));
			},
			freezeAutohide: windowId => this.ctx.send('panel-autohide', { id: windowId, freeze: true }),
			thawAutohide: windowId => this.ctx.send('panel-autohide', { id: windowId, freeze: false }),
			focusWindow: windowId => this.ctx.send('panel-focus', { id: windowId }),
			setWindowActive: (windowId, active) => this.ctx.send('panel-active', { id: windowId, active }),
			beginPluginMove: (windowId, uniqueId, iconName) => this.ctx.send('panel-plugin-move', { id: windowId, plugin: uniqueId, icon: iconName }),
			exitPanel: restart => { void PanelDBusService.exitPanel(restart, { quit: () => this.worker.quit(restart) }); },
			spawnCommandLine: async command => { await services.launcher.spawn(shellParseArgv(command)); },
			sessionClient: () => this.worker.sessionClient?.() ?? null,
			spawnCommandLineSync: async command => {
				const result = await services.launcher.spawnCapture(shellParseArgv(command));
				// a wait status of 127 << 8 is the shell's "command not found"
				if (result.status === 127 << 8) throw Error('Failed to execute child process "' + command + '" (No such file or directory)');
			},
			exists: async path => { try { await services.fs.stat(path); return true; } catch { return false; } },
			unlink: path => services.fs.unlink(path),
		};
	}

	private async showAbout(): Promise<void> {
		const model = panelDialogsAboutModel();
		// the logo at GtkAboutDialog's 128 px size (gtk_about_dialog_set_logo_icon_name)
		try {
			model.logoIconUrl = (await this.ctx.services.icons.lookup(model.logoIconName, 128))?.url;
		} catch { /* a missing logo is an empty image */ }
		let request = 0;
		const link = (uri: string) => {
			void panelDialogsShowAboutEmailHook(uri, {
				showTicTacToe: () => this.ctx.send('tic-tac-toe'),
				hideDialog: () => this.ctx.send('core-dialog-close', { request }),
				showUri: uri => this.ctx.services.launcher.openUri(uri),
				showError: (primary, message) => { void this.request({ kind: 'error', primary, message }); },
			});
		};
		request = this.nextRequest;
		void this.request({ kind: 'about', model }, { link });
	}

	// the JS gap check of the worker's reload: a module the wasm panel runs
	// but the JS panel has not ported fails the native panel, as before; a
	// plugin upstream cannot load waits for the remove-plugin dialog of load
	// externalIds are the plugins the external area runs (panel-plugin-external)
	checkLoad(config: PanelConfiguration, externalIds: ReadonlySet<number> = new Set()): PanelConfiguration {
		this.failedIds = new Set();
		for (const panel of config.panels)
			for (const plugin of panel.plugins) {
				if (plugin.name === null || plugin.id < 1) { this.failedIds.add(plugin.id); continue; }
				if (externalIds.has(plugin.id)) continue;
				const module = this.factory.modules.get(plugin.name);
				if (module?.mode === PanelModuleRunMode.Internal) continue;
				if (module?.mode === PanelModuleRunMode.External || Object.hasOwn(wasmStaticPlugins, plugin.name))
					throw Error('Native panel plugin not implemented: ' + plugin.name + '-' + plugin.id);
				this.failedIds.add(plugin.id);
			}
		return {
			...config,
			panels: config.panels.map(panel => ({ ...panel, plugins: panel.plugins.filter(plugin => !this.failedIds.has(plugin.id)) })),
		};
	}

	// after each worker reload
	async sync(config: PanelConfiguration): Promise<void> {
		if (!this.loading) return;
		await this.loading;
		await this.application.syncWindows(config);
	}

	// Ensure PanelApplication has finished loading and includes every panel
	// and plugin in config before handling provider signals, drag, or actions.
	async ensureLoaded(config?: PanelConfiguration): Promise<void> {
		await this.loadApplication();
		if (!config) return;
		const missing = config.panels.some(panel => {
			const win = this.application.getWindow(panel.id);
			if (!win) return true;
			return panel.plugins.some(plugin => plugin.name !== null && plugin.id >= 1 && !this.application.getProvider(plugin.id));
		});
		if (missing) await this.application.syncWindows(config);
	}

	// panel_dbus_name_acquired: panel_application_load once the view is up,
	// so its plugin loading failure dialogs can show
	private loadApplication(): Promise<void> {
		if (this.loading) return this.loading;
		this.loaded = true;
		this.loading = this.application.load(false).then(() => {});
		return this.loading;
	}

	async saveEverything(): Promise<void> {
		if (this.loaded) await this.application.save(SAVE_EVERYTHING);
	}

	// the remote-event of every plugin named pluginName (or name-id)
	pluginEvent(pluginName: string, name: string, variant: Variant): boolean {
		return this.dbusService().pluginEvent(pluginName, name, variant);
	}

	// port-service.ts exports org.xfce.Panel for the life of the port and
	// calls into the current worker; this service keeps the remote event queue
	private service?: PanelDBusService;
	private dbusService(): PanelDBusService {
		this.service ??= new PanelDBusService(null, this.dbus);
		return this.service;
	}

	// core messages from the view; false for messages the worker handles
	async receive(message: ProgramMessage): Promise<boolean> {
		const payload = message.payload as Record<string, unknown> | undefined;
		switch (message.type) {
			case 'ready':
				// gtk_dialog_run keeps its dialog until it is answered: a view that
				// went away (and took its dialogs with it) shows them again
				for (const entry of this.pending.values()) this.ctx.send('core-dialog', entry.dialog);
				void this.loadApplication().catch(error => this.error(error));
				return false;
			case 'core-dialog-response': {
				const request = Number(payload?.request);
				const entry = this.pending.get(request);
				this.pending.delete(request);
				entry?.resolve(payload?.result);
				return true;
			}
			case 'core-dialog-changed':
				this.pending.get(Number(payload?.request))?.changed?.(Number(payload?.active));
				return true;
			case 'core-dialog-link':
				if (typeof payload?.uri === 'string') this.pending.get(Number(payload.request))?.link?.(payload.uri);
				return true;
			case 'provider-signal': {
				await this.ensureLoaded();
				const provider = this.application.getProvider(Number(payload?.id));
				const signal = Number(payload?.signal);
				if (!provider || !Number.isInteger(signal)) return false;
				await this.application.pluginProviderSignal(provider, signal as ProviderSignal);
				return true;
			}
			case 'panel-drag-motion': {
				await this.ensureLoaded();
				const window = this.application.getWindow(Number(payload?.id));
				if (!window) return true;
				const target = typeof payload?.target === 'string' ? payload.target : null;
				const result = this.application.dragMotion(window, target, Number(payload?.x), Number(payload?.y));
				this.ctx.send('panel-drag-status', { id: window.id, ...result, highlight: window.itembar.highlightIndex });
				return true;
			}
			case 'panel-drag-drop': {
				const target = typeof payload?.target === 'string' ? payload.target : null;
				this.ctx.send('panel-drag-drop', { id: Number(payload?.id), accepted: this.application.dragDrop(target) });
				return true;
			}
			case 'panel-drag-data': {
				await this.ensureLoaded();
				const window = this.application.getWindow(Number(payload?.id));
				const info = typeof payload?.target === 'string' ? dropTargetNames[payload.target] : undefined;
				if (!window || info === undefined) return true;
				const data = payload?.data as string | number | string[] | null;
				const result = await this.application.dragDataReceived(window, info, data ?? null);
				this.ctx.send('panel-drag-finish', { id: window.id, ...result });
				return true;
			}
			case 'panel-drag-leave': {
				await this.ensureLoaded();
				const window = this.application.getWindow(Number(payload?.id));
				if (window) this.application.dragLeave(window);
				return true;
			}
			case 'panel-plugin-move-end':
				this.application.pluginMoveDragEnd();
				return true;
			case 'panel-action':
				await this.ensureLoaded();
				return this.panelAction(Number(payload?.id), String(payload?.event), payload?.value);
		}
		return false;
	}

	// the preferences dialog's panel and item actions (panel-preferences-dialog.c)
	private async panelAction(id: number, action: string, value: unknown): Promise<boolean> {
		if (!this.loaded) return false;
		const application = this.application;
		const window = application.getWindow(id);
		switch (action) {
			case 'add-panel': {
				// panel_preferences_dialog_panel_add
				const created = await application.newWindow(-1, true);
				this.ctx.send('preferences-select', { id: created.id });
				return true;
			}
			case 'remove-panel':
				// panel_preferences_dialog_panel_remove, after its confirmation
				if (window) await application.removeWindow(window);
				return true;
			case 'add-item':
				if (window && typeof value === 'string') await application.addNewItem(window, value, null);
				return true;
			case 'remove-items':
				// panel_preferences_dialog_item_remove: REMOVE_PLUGIN on each provider
				if (window && Array.isArray(value))
					for (const item of value) {
						const provider = application.getProvider(Number(item));
						if (provider && application.windowOfProvider(Number(item)) === window) await application.pluginProviderSignal(provider, ProviderSignal.RemovePlugin, window);
					}
				return true;
			case 'reorder-items':
				// panel_preferences_dialog_item_move: panel_itembar_reorder_child and
				// panel_application_save_window (SAVE_PLUGIN_IDS)
				if (window && Array.isArray(value) && value.length === window.itembar.getChildIds().length && value.every(item => window.itembar.getChild(Number(item)) !== null)) {
					value.forEach((item, index) => window.itembar.reorderChild(Number(item), index));
					await application.saveWindow(window, 1 << 2);
				}
				return true;
		}
		return false;
	}

	async dispose(): Promise<void> {
		this.disposed = true;
		for (const entry of this.pending.values()) entry.resolve(undefined);
		this.pending.clear();
		this.service?.finalize();
		this.application.destroyDialogs();
		if (this.loaded) await this.application.finalize();
	}
}

// the PanelDBusServiceTarget of the worker
export class PanelDBusTarget implements PanelDBusServiceTarget {
	constructor(private readonly core: PanelCore) {}
	showPreferences(active: number): void { this.core.worker.showDialog('preferences', active); }
	showItems(active: number): void { this.core.worker.showDialog('items', active); }
	saveEverything(): Promise<void> { return this.core.saveEverything(); }
	addNewItem(pluginName: string, args: string[] | null): Promise<void> { return this.core.application.addNewItem(null, pluginName, args); }
	getPlugins(pluginName: string): PanelCoreProvider[] { return this.core.factory.getPlugins(pluginName); }
	quit(): void { this.core.worker.quit(PanelDBusService.getRestart()); }
}
