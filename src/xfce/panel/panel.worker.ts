// xfce4-panel e801d6e2, panel/panel-application.c.
// Worker owns xfconf configuration, plugin I/O and timers. Incomplete
// plugin sets explicitly fail; no wrapper process is started.
import type { CloneValue, ProgramMessage, WorkerContext, WorkerProgram } from '../../vgtk/index.ts';
import type { XfconfChannel } from '../../vgtk/platform/index.ts';
import { loadReal, ProviderSignal, type PanelConfiguration, type PanelProperties } from './panel-application.ts';
import { listGuestDirectory } from '../../vgtk/platform/choosers.ts';
import { handleIconChooserMessage, type IconChooserRequest } from './icon-chooser.ts';
import {validatePanelProperty} from './panel-preferences-properties.ts';
import {loadPanelDialogData} from './panel-item-dialog.ts';
import { ModuleFactoryItemDialogFactory } from './panel-item-dialog-factory.ts';
import { panelDataFiles } from './panel-module-factory.ts';
import type { Rectangle } from './panel-window.ts';
import {addPanel,removePanel,addItem,removeItem,reorderItems} from './panel-mutations.ts';
import { validatePluginProperty } from './plugin-properties.ts';
import { implementedPluginNames } from './panel-module.ts';
import { ShowDesktopPlugin } from './plugins/showdesktop/showdesktop.ts';
import { ApplicationsMenuPlugin, type ApplicationsMenuState } from './plugins/applicationsmenu/applicationsmenu.ts';
import { ClockPlugin, clockProperties, type ClockState } from './plugins/clock/clock.ts';
import { TasklistPlugin, type TasklistPluginState } from './plugins/tasklist/tasklist.ts';
import { PagerPlugin, broadwayWorkspaceNames, pagerRowsSync, type PagerState } from './plugins/pager/pager.ts';
import { panelUtilsBroadwayScreen } from './panel-utils.ts';
import { SeparatorPlugin } from './plugins/separator/separator.ts';
import { WindowMenuPlugin, type WindowMenuState } from './plugins/windowmenu/windowmenu.ts';
import { DocklikePlugin, type DockState } from './plugins/docklike/docklike.ts';
import { panelScreenPosition as docklikeScreenPosition } from './plugins/docklike/group-menu.ts';
import { SnPlugin, type SnState } from './plugins/systray/sn-plugin.ts';
import { ActionsPlugin, type ActionsState } from './plugins/actions/actions.ts';
import { LauncherPlugin, type LauncherState } from './plugins/launcher/launcher.ts';
import { DirectoryMenuPlugin, type DirectoryState } from './plugins/directorymenu/directorymenu.ts';
import { WhiskerMenuPlugin } from './plugins/whiskermenu/whiskermenu.ts';
import type { WhiskerState } from './plugins/whiskermenu/whiskermenu-types.ts';
import { PanelPluginMetrics } from './vgtk-panel/panel-plugin.ts';
import { createWorkerExternals, externalEventValue, type ExternalPlugins, type ExternalPluginData } from './panel-plugin-external-host.ts';
import { PanelCore } from './panel-core.ts';
import { xfwWindowActionMenuIcons, xfwWindowActionParse } from './xfw/xfw-window-action-menu.ts';
import { bootMark } from '../../vgtk/platform/bootTrace.ts';

export type PanelPluginData =
	| { name: 'separator' }
	| { name: 'showdesktop'; icon: string; active: boolean; tooltip?: string }
	| { name: 'applicationsmenu'; state: ApplicationsMenuState }
	| { name: 'clock'; state: ClockState }
	| { name: 'tasklist'; state: TasklistPluginState }
	| { name: 'pager'; state: PagerState }
	| {name:'systray';state:SnState}
	| {name:'actions';state:ActionsState}
	| {name:'launcher';state:LauncherState}
	| {name:'directorymenu';state:DirectoryState}
	| {name:'whiskermenu';state:WhiskerState}
	| {name:'windowmenu';state:WindowMenuState}
	| {name:'docklike';state:DockState|null}
	| ExternalPluginData;

export interface PanelSnapshot {
	config: PanelConfiguration;
	data: Record<number, PanelPluginData>;
	// xfconf_channel_is_property_locked of each /panels/panel-N
	locked?: Record<number, boolean>;
	// monotonic snapshot revision so duplicate ready handshakes skip full DOM rebuilds
	revision?: number;
}

export class PanelWorker implements WorkerProgram {
	private readonly channel: XfconfChannel;
	private readonly showDesktop = new Map<number, ShowDesktopPlugin>();
	private readonly applicationsMenu = new Map<number, ApplicationsMenuPlugin>();
	private readonly tasklists = new Map<number, TasklistPlugin>();
	private readonly pagers = new Map<number, PagerPlugin>();
	private readonly trays = new Map<number, SnPlugin>();
	private readonly actions=new Map<number,ActionsPlugin>();
	private readonly launchers=new Map<number,LauncherPlugin>();
	private readonly directories = new Map<number, DirectoryMenuPlugin>();
	// plugins/whiskermenu: lives across reloads, as its settings follow property-changed
	private readonly whiskers = new Map<number, WhiskerMenuPlugin>();
	private readonly clocks = new Map<number, ClockPlugin>();
	// reloads queued or running
	private loads = 0;
	private reloadPending = false;
	private garconRefreshPending = false;
	private snapshotRevision = 0;
	// Self-issued xfconf normalization writes whose property-changed echoes
	// must not trigger redundant full-panel reloads right after boot.
	private readonly ignoredPropertyWrites = new Map<string, number>();
	private readonly windowMenus = new Map<number, WindowMenuPlugin>();
	// plugins/docklike: in-process here, wrapper-2.0 in the wasm panel
	private readonly docklikes = new Map<number, DocklikePlugin>();
	// plugins in wrapper-2.0 (panel-plugin-external-host.ts); undefined
	// without the platform seam, and external plugin sets are then refused
	private externals?: ExternalPlugins;
	private data: Record<number, PanelPluginData> = {};
	private config: PanelConfiguration = { panels: [], darkMode: false };
	private locked: Record<number, boolean> = {};
	private subscriptions: (() => void)[] = [];
	private disposed = false;
	private queue: Promise<void> = Promise.resolve();
	// panel-core.ts: the PanelApplication, module factory and D-Bus target
	core?: PanelCore;
	private corePromise?: Promise<PanelCore | undefined>;
	private readonly pendingMenuPopulations = new Map<number, Promise<void>>();
	private deferredMenus: { id: number; menu: ApplicationsMenuPlugin }[] = [];
	// Keep previous reload generations of plugins that own icon blob URLs
	// alive across one reload so the view does not fetch revoked URLs while
	// swapping snapshots or while a menu is still open.
	private readonly retiredUrlPlugins: Array<{ dispose(): void }[]> = [];
	private postPaintScheduled = false;
	private postPaintStarted = false;
	// panel_dbus_service_exit_panel, installed by port-service.ts
	onQuit?: (restart: boolean) => void;
	// xfce_session_client_get, installed by port-service.ts
	sessionClient?: () => { requestShutdown(): Promise<void> } | null;

	constructor(private readonly ctx: WorkerContext,private readonly applyDarkMode?:(dark:boolean)=>Promise<void>) {
		this.channel = ctx.services.xfconf.channel('xfce4-panel');
	}

	private sendActiveWindow():void {
		const window=this.ctx.services.windows.list().find(window=>window.active&&!window.minimized);
		// id and maximized let the panel window tell active-window-changed from geometry-changed and state-changed
		this.ctx.send('active-window',window?{id:window.id,x:window.x,y:window.y,width:window.width,height:window.height,maximized:window.maximized}:null);
	}
	get darkMode():boolean{return this.config.darkMode;}

	private sendSnapshot(bumpRevision = false): void {
		if (this.disposed) return;
		if (bumpRevision) this.snapshotRevision++;
		this.ctx.send('snapshot', { config: this.config, data: this.data, locked: this.locked, revision: this.snapshotRevision } as unknown as CloneValue);
	}

	private sendPlugin(id: number, data: PanelPluginData): void {
		if (this.disposed) return;
		this.data[id] = data;
		this.ctx.send('plugin-state', { id, data } as unknown as CloneValue);
	}

	private ensureCore(): Promise<PanelCore | undefined> {
		if (this.core) return Promise.resolve(this.core);
		if (this.disposed) return Promise.resolve(undefined);
		this.corePromise ??= PanelCore.create(this.ctx, this.channel, {
			remoteEvent: (plugin, name, value) => this.pluginRemoteEvent(plugin, name, value),
			save: async id => { await this.launchers.get(id)?.flushSave(); },
			// xfce_panel_plugin_provider_removed: launcher_plugin_removed deletes its desktop files
			removed: async id => { await this.launchers.get(id)?.removed(); },
			showDialog: (kind, panelId) => this.showDialog(kind, panelId),
			quit: restart => this.onQuit?.(restart),
			sessionClient: () => this.sessionClient?.() ?? null,
		}).then(core => {
			if (this.disposed) {
				void core.dispose().catch(() => {});
				return undefined;
			}
			this.core = core;
			return core;
		}, error => {
			this.corePromise = undefined;
			throw error;
		});
		return this.corePromise;
	}

	async start(): Promise<void> {
		const propertiesPromise = this.channel.getProperties('/') as Promise<PanelProperties>;
		await this.load(propertiesPromise, true);
		const changed = () => {
			if (this.reloadPending || this.disposed) return;
			this.reloadPending = true;
			queueMicrotask(() => {
				if (this.disposed) { this.reloadPending = false; return; }
				this.loads++;
				this.queue = this.queue.then(() => {
					this.reloadPending = false;
					if (this.disposed) return;
					return this.load();
				}).catch(error => {
					if (!this.disposed) this.ctx.send('error', String(error));
				}).finally(() => { this.loads--; });
			});
		};
		const garconChanged = () => {
			if (this.garconRefreshPending || this.disposed) return;
			this.garconRefreshPending = true;
			queueMicrotask(() => {
				if (this.disposed) { this.garconRefreshPending = false; return; }
				this.queue = this.queue.then(async () => {
					this.garconRefreshPending = false;
					if (this.disposed) return;
					await Promise.all([...this.applicationsMenu].map(async ([id, menu]) => {
						const fullState = await menu.populateMenu();
						if (this.disposed || this.applicationsMenu.get(id) !== menu) return;
						this.sendPlugin(id, { name: 'applicationsmenu', state: fullState });
					}));
				}).catch(error => {
					if (!this.disposed) console.warn('applicationsmenu: garcon refresh failed', error);
				});
			});
		};
		const handler = this.channel.connect('property-changed', (_channel: unknown, path: unknown, value: unknown) => {
			if (typeof path === 'string') {
				const ignored = this.ignoredPropertyWrites.get(path);
				if (ignored && ignored > 0) {
					if (ignored === 1) this.ignoredPropertyWrites.delete(path);
					else this.ignoredPropertyWrites.set(path, ignored - 1);
					return;
				}
				if (this.pluginPropertyChanged(path, value)) return;
			}
			changed();
		});
		this.subscriptions.push(() => this.channel.disconnect(handler));
		this.subscriptions.push(this.ctx.services.icons.subscribe(changed));
		this.subscriptions.push(this.ctx.services.garcon.subscribe(garconChanged));

		const windowMenuJson = new Map<number, string>();
		const pagerJson = new Map<number, string>();
		this.subscriptions.push(this.ctx.services.windows.subscribe(event => {
			this.sendActiveWindow();
			if (event.type === 'showing-desktop-changed')
				for (const plugin of this.showDesktop.values()) plugin.showDesktopChanged();
			if (event.type === 'workspace-changed' || event.type === 'workspaces-changed' ||
				event.type === 'added' || event.type === 'changed' || event.type === 'removed') {
				for (const [id, plugin] of this.pagers) {
					const state = plugin.snapshot();
					const serialized = JSON.stringify(state);
					if (pagerJson.get(id) === serialized) continue;
					pagerJson.set(id, serialized);
					this.sendPlugin(id, { name: 'pager', state });
				}
			}
			for (const [id, plugin] of this.windowMenus) {
				plugin.windowsChanged();
				const state = plugin.snapshot();
				const serialized = JSON.stringify(state);
				if (windowMenuJson.get(id) === serialized) continue;
				windowMenuJson.set(id, serialized);
				this.sendPlugin(id, { name: 'windowmenu', state });
			}
		}));
	}

	// panel_properties_bind (xfconf_g_property_bind) of a plugin: upstream an
	// xfconf change of one plugin property sets that property on that plugin
	// alone. Reloading every plugin instead took over 4 s to show a new
	// clock format. While a reload is queued it reads the channel itself.
	private pluginPropertyChanged(path: string, value: unknown): boolean {
		if (this.loads) return false;
		const match = /^\/plugins\/plugin-(\d+)\/([^/]+)$/.exec(path);
		if (!match) return false;
		const id = Number(match[1]);
		const key = match[2];
		const clock = this.clocks.get(id);
		if (clock) return clock.xfconfChanged(key, value);
		// Launcher saveDelayed writes its own normalized items list back to xfconf;
		// ignore the echo when it already matches the in-memory launcher items.
		if (key === 'items') {
			const launcher = this.launchers.get(id);
			if (launcher && Array.isArray(value)) {
				const current = launcher.getItemsProperty();
				if (current.length === value.length && current.every((item, index) => item === value[index])) return true;
			}
		}
		return false;
	}

	private trackIgnoredWrites(paths: readonly string[]): void {
		for (const path of paths) this.ignoredPropertyWrites.set(path, (this.ignoredPropertyWrites.get(path) ?? 0) + 1);
	}

	private async load(initialProperties?: Promise<PanelProperties>, isInitial = false): Promise<void> {
		if (this.disposed) return;
		if (isInitial) bootMark('panel:load-start');
		const rawProperties = await (initialProperties ?? this.channel.getProperties('/') as Promise<PanelProperties>);
		if (rawProperties['/plugins/plugin-2'] === 'tasklist' && rawProperties['/plugins/plugin-2/vibeos-docklike-migrated'] !== true) {
			rawProperties['/plugins/plugin-2'] = 'docklike';
			rawProperties['/plugins/plugin-2/vibeos-docklike-migrated'] = true;
			this.trackIgnoredWrites(['/plugins/plugin-2', '/plugins/plugin-2/vibeos-docklike-migrated']);
			void this.channel.setProperty('/plugins/plugin-2', 'docklike', 's').catch(() => {});
			void this.channel.setProperty('/plugins/plugin-2/vibeos-docklike-migrated', true, 'b').catch(() => {});
		}
		const config = loadReal(rawProperties);
		const allBuiltin = config.panels.every(panel =>
			panel.plugins.every(plugin => plugin.name !== null && plugin.id >= 1 && (implementedPluginNames as readonly string[]).includes(plugin.name))
		);
		this.externals ??= createWorkerExternals({services:this.ctx.services,channel:this.channel,send:(type,payload)=>this.ctx.send(type,payload),
			changed:(id,data)=>{this.data[id]=data;this.sendSnapshot(true);}});
		const externalModules = allBuiltin ? new Map() : (await this.externals?.resolve(config) ?? new Map());
		if (!allBuiltin && !this.core) await this.ensureCore();
		// panel-core.ts: a plugin upstream cannot load waits for the remove
		// dialog of panel_application_load_real instead of failing the panel,
		// and an empty /panels gets the application's empty window
		if (this.core) config.panels = this.core.checkLoad(config, new Set(externalModules.keys())).panels;
		else if (!allBuiltin) {
			for (const panel of config.panels) {
				for (const plugin of panel.plugins) {
					if (!(implementedPluginNames as readonly (string | null)[]).includes(plugin.name) && !externalModules.has(plugin.id))
						throw Error('Native panel plugin not implemented: ' + plugin.name + '-' + plugin.id);
				}
			}
			if (!config.panels.length) throw Error('Native panel has no configured panels; migration is not implemented');
		}
		// panel_window_set_locked of panel_application_xfconf_window_bindings;
		// query in parallel with plugin construction instead of sequentially after.
		const locked: Record<number, boolean> = {};
		const lockedPromise = Promise.all(config.panels.map(async panel => {
			try { locked[panel.id] = await this.channel.isPropertyLocked('/panels/panel-' + panel.id); } catch { locked[panel.id] = false; }
		}));
		const showDesktop = new Map<number, ShowDesktopPlugin>();
		const applicationsMenu = new Map<number, ApplicationsMenuPlugin>();
		const tasklists = new Map<number, TasklistPlugin>();
		const pagers = new Map<number, PagerPlugin>();
		const trays = new Map<number,SnPlugin>();
		const actions=new Map<number,ActionsPlugin>();
		const launchers=new Map<number,LauncherPlugin>();
		const directories = new Map<number, DirectoryMenuPlugin>();
		const whiskers = new Map<number, WhiskerMenuPlugin>();
		const clocks = new Map<number, ClockPlugin>();
		const windowMenus = new Map<number, WindowMenuPlugin>();
		const docklikes = new Map<number, DocklikePlugin>();
		const propertyWrites: [string, boolean | number | string, 'b' | 'u' | 's'][] = [];
		const data: Record<number, PanelPluginData> = {};
		const scale = this.ctx.services.display.monitors().find(monitor => monitor.primary)?.scale ?? 1;
		const writeBatches: [string, boolean | number | string, 'b' | 'u' | 's'][][] = [];
		const deferredMenus: { id: number; menu: ApplicationsMenuPlugin }[] = [];
		await Promise.all(config.panels.map(panel => {
			const number = (key: string, fallback: number) => typeof panel.properties[key] === 'number' ? Number(panel.properties[key]) : fallback;
			const metrics = new PanelPluginMetrics(number('size', 48), number('nrows', 1), number('icon-size', 0), number('mode', 0));
			return Promise.all(panel.plugins.map(async plugin => {
				if (plugin.name === 'separator') {
					// panel_properties_bind writes back a value set_property changed
					const writes: [string, boolean | number | string, 'b' | 'u' | 's'][] = [];
					for (const write of new SeparatorPlugin().construct(plugin.properties))
						writes.push(['/plugins/plugin-' + plugin.id + '/' + write.key, write.value, write.type]);
					writeBatches.push(writes);
					data[plugin.id] = { name: 'separator' };
				}
				else if (plugin.name === 'showdesktop') {
					const icon = (await this.ctx.services.icons.lookup('org.xfce.panel.showdesktop', metrics.getIconSize(), scale, { gicon: true }))?.url ?? '';
					const state = new ShowDesktopPlugin(this.ctx.services.windows, () => {
						this.sendPlugin(plugin.id, { name: 'showdesktop', icon, active: state.active, tooltip: state.updateTooltip() });
					});
					state.construct(plugin.properties);
					showDesktop.set(plugin.id, state);
					data[plugin.id] = { name: 'showdesktop', icon, active: state.active, tooltip: state.updateTooltip() };
				} else if (plugin.name === 'applicationsmenu') {
					const menu = new ApplicationsMenuPlugin(this.ctx.services, plugin.properties, scale, metrics.getIconSize(), metrics.nrows);
					const state = isInitial ? await menu.constructShell() : await menu.construct();
					applicationsMenu.set(plugin.id, menu);
					data[plugin.id] = { name: 'applicationsmenu', state };
					if (isInitial) deferredMenus.push({ id: plugin.id, menu });
				} else if (plugin.name === 'tasklist') {
					// the tasklist lives on across reloads: xfconf changes reach it as set_property
					let tasklist = this.tasklists.get(plugin.id);
					if (tasklist) await tasklist.update(plugin.properties, panel.properties, metrics.getSize(), metrics.nrows, metrics.mode, metrics.getIconSize());
					else {
						const created: TasklistPlugin = new TasklistPlugin({
							services: this.ctx.services, channel: this.channel, propertyBase: '/plugins/plugin-' + plugin.id,
							properties: plugin.properties, panelProperties: panel.properties, size: metrics.getSize(), nrows: metrics.nrows,
							mode: metrics.mode, iconSize: metrics.getIconSize(), scale,
							changed: state => { if (this.tasklists.get(plugin.id) === created) this.sendPlugin(plugin.id, { name: 'tasklist', state }); },
							error: (primary, secondary) => this.ctx.send('plugin-error', { primary, secondary }),
						});
						await created.construct();
						tasklist = created;
					}
					tasklists.set(plugin.id, tasklist);
					data[plugin.id] = { name: 'tasklist', state: tasklist.snapshot() };
				} else if (plugin.name === 'pager') {
					const services = this.ctx.services;
					const pager = new PagerPlugin(services.windows, plugin.properties,
						panelUtilsBroadwayScreen(services.windows, services.workspaceGroups, () => services.display.monitors().length, broadwayWorkspaceNames),
						() => {
							const monitor = services.display.monitors().find(mon => mon.primary) ?? services.display.monitors()[0];
							return { width: monitor?.width || 1280, height: monitor?.height || 720 };
						});
					pagers.set(plugin.id, pager);
					data[plugin.id] = {name:'pager',state:pager.snapshot()};
				} else if (plugin.name === 'systray') {
					// the tray lives on across reloads: it owns the watcher name and the items
					let tray = this.trays.get(plugin.id);
					if (!tray) {
						const created: SnPlugin = new SnPlugin(this.ctx.services, this.channel, '/plugins/plugin-' + plugin.id, plugin.properties, () => {
							this.queue = this.queue.then(async () => { if (this.trays.get(plugin.id) === created) this.sendPlugin(plugin.id, {name: 'systray', state: await created.snapshot()}); })
								.catch(error => this.ctx.send('error', String(error)));
						});
						tray = created;
					}
					tray.configure(plugin.properties, metrics.getSize(), metrics.nrows, metrics.getIconSize(), metrics.mode, scale);
					trays.set(plugin.id, tray);
					data[plugin.id] = {name: 'systray', state: await tray.snapshot()};
				} else if (plugin.name === 'actions') {
					const action=new ActionsPlugin(this.ctx.services,plugin.properties,scale,metrics.getIconSize(),{
						confirmation:state=>this.ctx.send('action-confirmation',{id:plugin.id,state} as unknown as CloneValue),
						showError:(primary,secondary)=>this.ctx.send('plugin-error',{primary,secondary}),
						// update the actions view in place without rebuilding the panel itembar
						packed:state=>{if(this.actions.get(plugin.id)!==action)return;this.sendPlugin(plugin.id,{name:'actions',state});},
						storeItems:items=>this.channel.setProperty('/plugins/plugin-'+plugin.id+'/items',items),
					});
					actions.set(plugin.id,action);data[plugin.id]={name:'actions',state:await action.construct()};
				} else if (plugin.name === 'launcher') {
					// the plugin lives on across reloads: xfconf changes reach it as set_property
					let launcher=this.launchers.get(plugin.id);
					if(launcher)await launcher.updateProperties(plugin.properties,scale,metrics.getIconSize());
					else{
						const created:LauncherPlugin=new LauncherPlugin(this.ctx.services,plugin.id,scale,metrics.getIconSize(),{
							save:items=>{const path='/plugins/plugin-'+plugin.id+'/items';this.trackIgnoredWrites([path]);return this.channel.setProperty(path,items);},
							changed:()=>{this.queue=this.queue.then(async()=>{if(this.launchers.get(plugin.id)===created)this.sendPlugin(plugin.id,{name:'launcher',state:await created.snapshot()});}).catch(error=>this.ctx.send('error',String(error)));},
							error:(primary,secondary,dialog)=>this.ctx.send('launcher-error',{id:plugin.id,primary,secondary,dialog}),
						});
						await created.construct(plugin.properties);launcher=created;
					}
					launchers.set(plugin.id,launcher);data[plugin.id]={name:'launcher',state:await launcher.snapshot()};
				} else if (plugin.name === 'directorymenu') {
					const directory=new DirectoryMenuPlugin(this.ctx.services,plugin.properties,scale,metrics.getIconSize(),(primary,secondary)=>this.ctx.send('plugin-error',{primary,secondary}));
					directories.set(plugin.id,directory);data[plugin.id]={name:'directorymenu',state:await directory.snapshot()};
					// directory_menu_plugin_construct: with no stored base-directory the
					// plugin sets g_get_home_dir (), which its binding writes to xfconf
					if(plugin.properties['base-directory']===undefined)writeBatches.push([['/plugins/plugin-'+plugin.id+'/base-directory',String(directory.getProperty('base-directory')),'s']]);
				} else if (plugin.name === 'whiskermenu') {
					const whiskerMetrics={size:metrics.getSize(),nrows:metrics.nrows,iconSize:metrics.getIconSize(),mode:metrics.mode};
					let whisker=this.whiskers.get(plugin.id);
					if(whisker)await whisker.update(plugin.properties,whiskerMetrics);
					else{
						const base='/plugins/plugin-'+plugin.id;
						const created:WhiskerMenuPlugin=new WhiskerMenuPlugin(this.ctx.services,plugin.id,
							message=>{if(!this.disposed)this.ctx.send('whiskermenu',{id:plugin.id,message} as unknown as CloneValue);},
							()=>{this.queue=this.queue.then(async()=>{if(this.whiskers.get(plugin.id)===created)this.sendPlugin(plugin.id,{name:'whiskermenu',state:await created.snapshot()});}).catch(error=>this.ctx.send('error',String(error)));},
							(property,value,signature)=>value===null?this.channel.resetProperty(base+property,signature==='reset-recursive')
								:Array.isArray(value)?this.channel.setProperty(base+property,value):this.channel.setProperty(base+property,value,signature as 'b'|'i'|'s'),
							scale);
						await created.init(plugin.properties,whiskerMetrics);whisker=created;
					}
					whiskers.set(plugin.id,whisker);data[plugin.id]={name:'whiskermenu',state:await whisker.snapshot()};
				} else if (plugin.name === 'windowmenu') {
					// GTK_ICON_SIZE_MENU (16) for the menu items, the panel icon size for the button
					const lookup = async (name: string, size: number) => (await this.ctx.services.icons.lookup(name, size, scale, { gicon: true }))?.url ?? '';
					const [desktop, missing, add, remove, actionsIcons] = await Promise.all([
						lookup('user-desktop', metrics.getIconSize()),
						lookup('image-missing', metrics.getIconSize()),
						lookup('list-add', 16),
						lookup('list-remove', 16),
						xfwWindowActionMenuIcons(async (name, size) => await this.ctx.services.icons.lookup(name, size, scale, { gicon: true })),
					]);
					const menu = new WindowMenuPlugin(this.ctx.services, plugin.properties, {
						desktop, missing, add, remove, actions: actionsIcons,
					});
					windowMenus.set(plugin.id, menu);
					data[plugin.id] = { name: 'windowmenu', state: menu.snapshot() };
				} else if (plugin.name === 'docklike' && !externalModules.has(plugin.id)) {
					// lives on across reloads; the panel's size, mode, position and
					// output reach it as the provider's size and position signals
					let dock = this.docklikes.get(plugin.id);
					if (!dock) {
						const created: DocklikePlugin = new DocklikePlugin(this.ctx.services, plugin.id, scale,
							state => { if (this.docklikes.get(plugin.id) === created) this.sendPlugin(plugin.id, { name: 'docklike', state }); },
							message => this.ctx.send('error', message));
						await created.init(isInitial);
						dock = created;
					}
					const output = typeof panel.properties['output-name'] === 'string' ? panel.properties['output-name'] : null;
					dock.setPanel(metrics.getSize(), metrics.mode, docklikeScreenPosition(panel.properties.position, metrics.mode), output);
					docklikes.set(plugin.id, dock);
					data[plugin.id] = { name: 'docklike', state: dock.snapshot() };
				} else if (plugin.name === 'clock') {
					const clock: ClockPlugin = await ClockPlugin.create(this.ctx.services, plugin.properties, {
						panelMode: metrics.mode,
						update: state => { if (this.clocks.get(plugin.id) === clock) this.sendPlugin(plugin.id, { name: 'clock', state }); },
						persist: (key, value) => {
							const path = '/plugins/plugin-' + plugin.id + '/' + key;
							this.trackIgnoredWrites([path]);
							void this.channel.setProperty(path, value, clockProperties[key]?.type);
						},
						message: message => message.kind === 'error'
							? this.ctx.send('plugin-error', { primary: message.primary, secondary: message.secondary })
							: this.ctx.send('clock', { id: plugin.id, message } as unknown as CloneValue),
					});
					clocks.set(plugin.id, clock);
					data[plugin.id] = { name: 'clock', state: clock.snapshot() };
				}
			}));
		}));
		for (const batch of writeBatches) propertyWrites.push(...batch);
		if (this.disposed) {
			for (const plugin of showDesktop.values()) plugin.dispose();
			for(const [id,launcher] of launchers)if(this.launchers.get(id)!==launcher)launcher.dispose();
			for (const [id, tasklist] of tasklists) if (this.tasklists.get(id) !== tasklist) tasklist.dispose();
			for (const [id, dock] of docklikes) if (this.docklikes.get(id) !== dock) dock.dispose();
			for (const [id, whisker] of whiskers) if (this.whiskers.get(id) !== whisker) whisker.dispose();
			return;
		}
		for (const plugin of this.showDesktop.values()) plugin.dispose();
		this.showDesktop.clear();
		for (const [id, plugin] of showDesktop) this.showDesktop.set(id, plugin);
		const retiredBatch: { dispose(): void }[] = [...this.applicationsMenu.values(), ...this.directories.values()];
		this.applicationsMenu.clear();
		for (const [id, plugin] of applicationsMenu) this.applicationsMenu.set(id, plugin);
		for (const clock of this.clocks.values()) clock.dispose();
		this.clocks.clear();
		for (const [id, clock] of clocks) this.clocks.set(id, clock);
		for (const [id, plugin] of this.tasklists) if (tasklists.get(id) !== plugin) plugin.dispose();
		this.tasklists.clear();
		for (const [id, plugin] of tasklists) this.tasklists.set(id, plugin);
		// pager_plugin_set_property PROP_ROWS keeps every pager's rows equal
		const previousRows = new Map([...this.pagers].map(([id, pager]) => [id, pager.rows]));
		for (const write of pagerRowsSync([...pagers.keys()], previousRows, new Map([...pagers].map(([id, pager]) => [id, pager.rows]))))
			propertyWrites.push(['/plugins/plugin-' + write.id + '/rows', write.rows, 'u']);
		this.pagers.clear();
		for (const [id, plugin] of pagers) this.pagers.set(id, plugin);
		this.windowMenus.clear();
		for (const [id, plugin] of windowMenus) this.windowMenus.set(id, plugin);
		for (const [id, dock] of this.docklikes) if (docklikes.get(id) !== dock) dock.dispose();
		this.docklikes.clear();
		for (const [id, dock] of docklikes) this.docklikes.set(id, dock);
		for (const [id, tray] of this.trays) if (trays.get(id) !== tray) tray.free();
		this.trays.clear();
		for(const [id,tray] of trays)this.trays.set(id,tray);
		for(const action of this.actions.values())action.dispose();
		this.actions.clear();for(const [id,action] of actions)this.actions.set(id,action);
		// launcher_plugin_free_data runs a pending save for plugins that left
		for(const [id,launcher] of this.launchers)if(launchers.get(id)!==launcher)await launcher.freeData();
		this.launchers.clear();for(const [id,launcher] of launchers)this.launchers.set(id,launcher);
		this.directories.clear();for(const [id,directory] of directories)this.directories.set(id,directory);
		if (retiredBatch.length) {
			this.retiredUrlPlugins.push(retiredBatch);
			while (this.retiredUrlPlugins.length > 2) {
				for (const plugin of this.retiredUrlPlugins.shift()!) plugin.dispose();
			}
		}
		for(const [id,whisker] of this.whiskers)if(whiskers.get(id)!==whisker)whisker.dispose();
		this.whiskers.clear();for(const [id,whisker] of whiskers)this.whiskers.set(id,whisker);
		// place, update or drop the plugins that run in wrapper-2.0
		this.externals?.sync(config,externalModules);
		for(const id of externalModules.keys()){const external=this.externals?.data(id);if(external)data[id]=external;}
		await lockedPromise;
		if (isInitial) bootMark('panel:plugins-done');
		this.data = data;
		if(this.config.panels.length&&this.config.darkMode!==config.darkMode)await this.applyDarkMode?.(config.darkMode);
		this.config = config;
		this.locked = locked;
		this.sendSnapshot(true);
		if (isInitial) bootMark('panel:snapshot-sent');
		for (const clock of this.clocks.values()) clock.start();
		if (isInitial) {
			if (propertyWrites.length) {
				this.trackIgnoredWrites(propertyWrites.map(([path]) => path));
				void Promise.all(propertyWrites.map(([path, value, type]) => this.channel.setProperty(path, value, type)))
					.catch(error => { if (!this.disposed) this.ctx.send('error', String(error)); });
			}
			this.deferredMenus = deferredMenus;
		} else {
			await this.core?.sync(config);
			if (propertyWrites.length) {
				this.trackIgnoredWrites(propertyWrites.map(([path]) => path));
				await Promise.all(propertyWrites.map(([path, value, type]) => this.channel.setProperty(path, value, type)));
			}
		}
	}

	private runPostPaintWork(readyMessage?: ProgramMessage): void {
		if (this.postPaintStarted || this.disposed) return;
		this.postPaintStarted = true;
		for (const dock of this.docklikes.values()) dock.startBackgroundInit();
		for (const { id, menu } of this.deferredMenus.splice(0)) {
			const populate = menu.populateMenu().then(fullState => {
				if (this.disposed || this.applicationsMenu.get(id) !== menu) return;
				this.sendPlugin(id, { name: 'applicationsmenu', state: fullState });
			}).catch(error => {
				if (!this.disposed) console.warn('applicationsmenu: background populate failed', error);
			}).finally(() => {
				if (this.pendingMenuPopulations.get(id) === populate) this.pendingMenuPopulations.delete(id);
			});
			this.pendingMenuPopulations.set(id, populate);
		}
		void this.ensureCore().then(async core => {
			if (!core || this.disposed) return;
			await core.receive(readyMessage ?? { type: 'ready' });
			await core.ensureLoaded(this.config);
		}).catch(error => { if (!this.disposed) this.ctx.send('error', String(error)); });
	}

	panelId(requested: number): number | undefined {
		return this.config.panels.find(panel=>panel.id===requested)?.id??this.config.panels[0]?.id;
	}
	showDialog(kind:'preferences'|'items',requested:number):void {
		const id=this.panelId(requested);
		if(id!==undefined)this.ctx.send('open-'+kind,{id});
	}
	async addNewItem(name:string,args:string[]):Promise<void>{
		// panel_dbus_service_add_new_item: an empty first argument is no arguments
		if(this.core){await this.core.dbus.addNewItem(name,args.length&&args[0]!==''?args:null);return;}
		if(!(implementedPluginNames as readonly string[]).includes(name))return;
		if(this.config.panels.length>1){
			this.ctx.send('choose-panel',{name,args});
			return;
		}
		const id=this.panelId(0);if(id!==undefined)await this.addToPanel(id,name,args);
	}
	async addToPanel(panelId:number,name:string,args:string[]):Promise<void>{
		const config=loadReal(await this.channel.getProperties('/') as PanelProperties);
		await addItem(config,this.channel,panelId,name,args);
	}
	async save():Promise<void>{
		await this.queue;
		// panel_application_save (SAVE_EVERYTHING): ids, names and each provider's save
		if(this.core?.application.windows.length)await this.core.saveEverything();
		else for(const launcher of this.launchers.values())await launcher.flushSave();
		this.externals?.save();
		for(const dock of this.docklikes.values())await dock.flush();
	}
	// the remote_event of one plugin, for panel_dbus_service_plugin_event
	pluginRemoteEvent(plugin:{id:number;name:string},name:string,value:unknown):boolean{
		const external=this.externals?.remoteEvent(plugin.name+'-'+plugin.id,name,externalEventValue(value));
		if(external!==undefined)return external;
		// Plugin::remoteEvent: "settings" pops up the dialog, "about" the about dialog
		if(plugin.name==='docklike'&&(name==='settings'||name==='about')){this.ctx.send('docklike-dialog',{id:plugin.id,dialog:name});return true;}
		if(plugin.name==='showdesktop'&&name==='show'){
			const show=this.showDesktop.get(plugin.id);
			if(show){void show.remoteEvent(name,value).catch(error=>this.ctx.send('error',String(error)));return true;}
		}
		if(name==='popup'&&(plugin.name==='applicationsmenu'||plugin.name==='directorymenu'||plugin.name==='windowmenu')){
			this.ctx.send('remote-popup',{id:plugin.id,atPointer:value===true});return true;
		}
		const whisker=plugin.name==='whiskermenu'?this.whiskers.get(plugin.id):undefined;
		if(whisker)return whisker.remoteEvent(name,value);
		if(plugin.name==='launcher'){
			const data=this.data[plugin.id];
			if(name==='popup'&&data?.name==='launcher'&&data.state.items.length>1){
				this.ctx.send('remote-popup',{id:plugin.id,atPointer:false});return true;
			}
			if(name==='disable-tooltips'&&typeof value==='boolean')
				void this.channel.setProperty('/plugins/plugin-'+plugin.id+'/disable-tooltips',value,'b').catch(error=>this.ctx.send('error',String(error)));
		}
		return false;
	}
	async remoteEvent(pluginName:string,name:string,value:unknown):Promise<boolean>{
		// PanelDBusService.pluginEvent over the factory's providers; the variant
		// is rebuilt from the value port-service unwrapped
		if(this.core?.application.windows.length){
			const variant=value!==null&&typeof value==='object'&&'signature' in value?value as {signature:string;value:unknown}:value===undefined||value===null?{signature:'y',value:0}:{signature:typeof value==='boolean'?'b':typeof value==='string'?'s':'d',value};
			return this.core.pluginEvent(pluginName,name,variant);
		}
		const external=this.externals?.remoteEvent(pluginName,name,externalEventValue(value));
		if(external!==undefined)return external;
		const plugins=this.config.panels.flatMap(panel=>panel.plugins);
		const matching=plugins.filter(plugin=>plugin.name===pluginName);
		if(!matching.length)matching.push(...plugins.filter(plugin=>plugin.name+'-'+plugin.id===pluginName));
		for(const plugin of matching){
			if(plugin.name==='docklike'&&(name==='settings'||name==='about')){this.ctx.send('docklike-dialog',{id:plugin.id,dialog:name});return true;}
			if(plugin.name==='showdesktop'&&name==='show'){
				const show=this.showDesktop.get(plugin.id);
				if(show)return show.remoteEvent(name,value);
			}
			if(name==='popup'&&(plugin.name==='applicationsmenu'||plugin.name==='directorymenu'||plugin.name==='windowmenu')){
				this.ctx.send('remote-popup',{id:plugin.id,atPointer:value===true});return true;
			}
			const whisker=plugin.name==='whiskermenu'?this.whiskers.get(plugin.id):undefined;
			if(whisker&&whisker.remoteEvent(name,value))return true;
			if(plugin.name==='launcher'){
				const data=this.data[plugin.id];
				if(name==='popup'&&data?.name==='launcher'&&data.state.items.length>1){
					this.ctx.send('remote-popup',{id:plugin.id,atPointer:false});return true;
				}
				if(name==='disable-tooltips'&&typeof value==='boolean')
					await this.channel.setProperty('/plugins/plugin-'+plugin.id+'/disable-tooltips',value,'b');
			}
		}
		return false;
	}

	private applyItembarLayout(payload: unknown): void {
		const { id, layout } = (payload ?? {}) as { id?: unknown; layout?: { allocation?: Rectangle; children?: { id: number; alloc: Rectangle; row: number }[] } };
		const itembar = this.core?.application.getWindow(Number(id))?.itembar;
		if (!itembar || !layout?.allocation || !Array.isArray(layout.children)) return;
		itembar.allocation = { ...layout.allocation };
		for (const child of itembar.children) {
			const placed = child && layout.children.find(entry => entry.id === child.id);
			if (child && placed) { child.alloc = { ...placed.alloc }; child.row = placed.row; }
		}
	}

	// the file of a background-image URI (panel_base_window_set_background_image_css
	// hands GTK a file:// url; the view needs the bytes for a blob URL)
	private async sendBackgroundImage(payload: unknown): Promise<void> {
		const { uri } = (payload ?? {}) as { uri?: unknown };
		if (typeof uri !== 'string' || !uri.startsWith('file:///')) return;
		const path = decodeURIComponent(uri.slice('file://'.length));
		let bytes: Uint8Array;
		try { bytes = await this.ctx.services.fs.readFile(path); } catch { return; }
		const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
		const mime = ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', bmp: 'image/bmp' } as Record<string, string>)[ext] ?? '';
		this.ctx.send('panel-background-image', { uri, bytes, mime });
	}

	private profilesDirectory(): string {
		const env = this.ctx.services.env ?? {};
		const configHome = (env.XDG_CONFIG_HOME || ((env.HOME || '/home/user') + '/.config')).replace(/\/$/, '');
		return configHome + '/xfce4/panel-profiles';
	}

	private async handleProfiles(payload: unknown): Promise<void> {
		const req = (payload ?? {}) as { action?: unknown; name?: unknown; properties?: unknown };
		const fs = this.ctx.services.fs;
		const dir = this.profilesDirectory();
		const safeName = (raw: unknown): string => {
			const cleaned = String(raw ?? '').trim().replace(/[\\/:\0]+/g, '_').slice(0, 80);
			return cleaned || 'profile';
		};
		if (req.action === 'save' && typeof req.name === 'string') {
			const name = req.name.trim() || 'Backup';
			const properties = await this.channel.getProperties('/');
			const savedAt = new Date().toISOString();
			try { await fs.mkdir(dir, true); } catch {}
			const bytes = new TextEncoder().encode(JSON.stringify({ name, savedAt, properties }, null, 2));
			await fs.writeFileAtomic(dir + '/' + safeName(name) + '.json', bytes);
		} else if (req.action === 'import' && typeof req.name === 'string' && req.properties && typeof req.properties === 'object') {
			const name = req.name.trim() || 'Imported';
			const savedAt = new Date().toISOString();
			try { await fs.mkdir(dir, true); } catch {}
			const bytes = new TextEncoder().encode(JSON.stringify({ name, savedAt, properties: req.properties }, null, 2));
			await fs.writeFileAtomic(dir + '/' + safeName(name) + '.json', bytes);
		} else if (req.action === 'apply' && typeof req.name === 'string') {
			let raw: Uint8Array;
			try { raw = await fs.readFile(dir + '/' + safeName(req.name) + '.json'); } catch { return; }
			const parsed = JSON.parse(new TextDecoder().decode(raw)) as { properties?: Record<string, unknown> };
			const props = parsed?.properties;
			if (props && typeof props === 'object') {
				await this.channel.resetProperty('/', true);
				for (const [key, value] of Object.entries(props)) {
					if (!key.startsWith('/') || value === undefined || value === null) continue;
					await this.channel.setProperty(key, value as Parameters<XfconfChannel['setProperty']>[1]);
				}
			}
		} else if (req.action === 'delete' && typeof req.name === 'string') {
			try { await fs.unlink(dir + '/' + safeName(req.name) + '.json'); } catch {}
		} else if (req.action === 'reset') {
			await this.channel.resetProperty('/', true);
		}
		const profiles: { name: string; modified: string }[] = [];
		try {
			const entries = await fs.readDir(dir);
			for (const entry of entries) {
				const fileName = typeof entry === 'string' ? entry : entry.name;
				if (!fileName.endsWith('.json')) continue;
				const fallbackName = fileName.slice(0, -5);
				let name = fallbackName;
				let modified = '';
				try {
					const raw = await fs.readFile(dir + '/' + fileName);
					const parsed = JSON.parse(new TextDecoder().decode(raw)) as { name?: unknown; savedAt?: unknown };
					if (typeof parsed.name === 'string' && parsed.name.trim()) name = parsed.name.trim();
					if (typeof parsed.savedAt === 'string') modified = parsed.savedAt.slice(0, 16).replace('T', ' ');
				} catch {}
				profiles.push({ name, modified });
			}
		} catch {}
		profiles.sort((a, b) => b.modified.localeCompare(a.modified) || a.name.localeCompare(b.name));
		const current = await this.channel.getProperties('/');
		this.ctx.send('panel-profiles', { profiles, current } as unknown as CloneValue);
	}

	async receive(message: ProgramMessage): Promise<void> {
		if (message.type === 'ready') {
			this.sendSnapshot();this.sendActiveWindow();
			// Defer background garcon menu population, docklike app scan, and
			// PanelCore creation until after the browser paints the initial panel.
			if (!this.postPaintScheduled) {
				this.postPaintScheduled = true;
				setTimeout(() => this.runPostPaintWork(message), 50);
			}
			return;
		}
		// panel_itembar_get_drop_index reads the itembar allocations; the
		// application's itembar is never allocated, so the view sends its own
		if(message.type==='panel-drag-motion'){
			const core=await this.ensureCore().catch(()=>undefined);
			if(core)await core.ensureLoaded(this.config);
			this.applyItembarLayout(message.payload);
		}
		if(message.type==='provider-signal'||message.type.startsWith('core-dialog')||message.type.startsWith('panel-drag-')){
			const core=await this.ensureCore().catch(()=>undefined);
			if(core&&message.type!=='core-dialog-response'&&message.type!=='core-dialog-changed'&&message.type!=='core-dialog-link')
				await core.ensureLoaded(this.config);
		}
		if(this.core&&await this.core.receive(message))return;
		if(message.type==='provider-signal'){
			const req=message.payload as {id?:number;signal?:number}|undefined;
			if(typeof req?.id==='number'&&typeof req.signal==='number'){
				const panel=this.config.panels.find(p=>p.plugins.some(plugin=>plugin.id===req.id));
				const panelId=panel?.id??this.config.panels[0]?.id;
				if(req.signal===ProviderSignal.AddNewItems&&panelId!==undefined){this.showDialog('items',panelId);return;}
				if(req.signal===ProviderSignal.PanelPreferences&&panelId!==undefined){this.showDialog('preferences',panelId);return;}
				if(req.signal===ProviderSignal.PanelLogout){await (await this.ensureCore().catch(()=>undefined))?.application.logout();return;}
				if(req.signal===ProviderSignal.PanelAbout){(await this.ensureCore().catch(()=>undefined))?.application.host.showAbout();return;}
				if(req.signal===ProviderSignal.PanelHelp){(await this.ensureCore().catch(()=>undefined))?.application.host.showHelp(null,null);return;}
				if(req.signal===ProviderSignal.RemovePlugin&&panel){
					await this.channel.setProperty('/panels/panel-'+panel.id+'/plugin-ids',panel.plugins.filter(p=>p.id!==req.id).map(p=>p.id));
					await this.launchers.get(req.id)?.removed();
					await this.channel.resetProperty('/plugins/plugin-'+req.id,true);
					return;
				}
			}
			return;
		}
		if(message.type==='panel-background-image'){await this.sendBackgroundImage(message.payload);return;}
		if(message.type==='panel-profiles'){await this.handleProfiles(message.payload);return;}
		if(this.externals?.receive(message.type,message.payload))return;
		if(message.type==='icon-chooser'){await handleIconChooserMessage(this.ctx.services,message.payload as unknown as IconChooserRequest,reply=>this.ctx.send('icon-chooser',reply));return;}
		const payload = message.payload as { id?: number; event?: string; value?: unknown } | undefined;
		if (!payload || typeof payload.id !== 'number') return;
		if (message.type === 'position' && typeof payload.value === 'string') {
			if (!this.config.panels.some(panel => panel.id === payload.id)) return;
			await this.channel.setProperty('/panels/panel-' + payload.id + '/position', payload.value, 's');
			return;
		}
		if(message.type==='choose-panel'){
			const choice=message.payload as {id:number;name:string;args:string[]};
			if(typeof choice.name==='string'&&Array.isArray(choice.args)&&choice.args.every(arg=>typeof arg==='string'))await this.addToPanel(choice.id,choice.name,choice.args);
			return;
		}
		if(message.type==='panel-property'){
			const req=message.payload as {id:number;key:string;value:unknown};
			if(!this.config.panels.some(p=>p.id===req.id)||typeof req.key!=='string')return;
			const spec=validatePanelProperty(req.key,req.value);
			if(spec)await this.channel.setProperty(req.key==='dark-mode'?'/panels/dark-mode':'/panels/panel-'+req.id+'/'+req.key,req.value as Parameters<XfconfChannel['setProperty']>[1],spec.type,'element' in spec?spec.element:undefined);
			return;
		}
		// panel-preferences-dialog.c and panel-item-dialog.c data that needs file I/O
		if(message.type==='dialog-data'){
			await this.ensureCore().catch(()=>undefined);
			const services=this.ctx.services,scale=services.display.monitors().find(monitor=>monitor.primary)?.scale??1;
			const dataFiles=panelDataFiles(services.fs);
			const encoder=new TextEncoder();
			const lookupIcon=async(name:string,size:number)=>{
				try{return (await services.icons.lookup(name,size,scale))?.url;}catch{return undefined;}
			};
			const data=await loadPanelDialogData({
				readDir:async path=>await dataFiles.readDir(path)??[],
				readFile:async path=>{
					const text=await dataFiles.readText(path);
					if(text!==null)return encoder.encode(text);
					return services.fs.readFile(path);
				},
				stat:path=>services.fs.stat(path),env:services.env??{},
				lookupIcon,
				getProperty:path=>this.channel.getProperty(path),hasProperty:path=>this.channel.hasProperty(path),
			},this.config.panels.flatMap(panel=>panel.plugins),name=>(implementedPluginNames as readonly string[]).includes(name));
			// the dialog lists the modules of the application's PanelModuleFactory;
			// a module the JS panel has no code for counts as one whose library is missing
			if(this.core){
				const factory=new ModuleFactoryItemDialogFactory(this.core.factory);await factory.refresh();
				const factoryModules=factory.getModules().filter(module=>(implementedPluginNames as readonly string[]).includes(module.name)).map(module=>({...module}));
				if(factoryModules.length)data.modules=factoryModules;
			}
			const missingIcons=[...new Set(data.modules.map(m=>m.iconName).filter((n):n is string=>Boolean(n)&&!data.iconUrls[n]))];
			await Promise.all(missingIcons.map(async name=>{
				const bySize:Record<number,string>={};
				await Promise.all([24,32].map(async size=>{
					const url=await lookupIcon(name,size);
					if(url)bySize[size]=url;
				}));
				data.iconUrls[name]=bySize;
			}));
			this.ctx.send('dialog-data',data as unknown as CloneValue);
			return;
		}
		if(message.type==='panel-action'){
			const id=payload.id;
			const action=payload.event;
			const value=payload.value;
			// the panel window menu (panel_window_menu_popup): panel_application_logout,
			// panel_dialogs_show_about and panel_utils_show_help (NULL, NULL, NULL)
			if(action==='logout'){await (await this.ensureCore())?.application.logout();return;}
			if(action==='about'){(await this.ensureCore())?.application.host.showAbout();return;}
			if(action==='window-help'){(await this.ensureCore())?.application.host.showHelp(null,null);return;}
			// panel_utils_show_help (dialog, page, NULL) of the preferences and
			// Add New Items dialogs: help.rc auto-online, else "Read the manual"
			if(action==='help'){(await this.ensureCore())?.application.host.showHelp(typeof value==='string'?value:'preferences',null);return;}
			if(action==='profiles'){await this.ctx.services.launcher.spawn(['xfce4-panel-profiles']);return;}
			// g_spawn_command_line_async of the dialogs' fixed program names
			if(action==='spawn'&&typeof value==='string'&&['xfce4-panel-profiles','xfpanel-switch','xfwm4-tweaks-settings'].includes(value)){await this.ctx.services.launcher.spawn([value]);return;}
			if(action==='add-new-item'&&typeof value==='string'){await this.addNewItem(value,[]);return;}
			const config=loadReal(await this.channel.getProperties('/') as PanelProperties);
			if(action==='add-panel'){
				const selected=await addPanel(config,this.channel);
				this.ctx.send('preferences-select',{id:selected});
			}else if(action==='remove-panel')await removePanel(config,this.channel,id);
			else if(action==='add-item'&&typeof value==='string')await addItem(config,this.channel,id,value);
			else if(action==='remove-items'&&Array.isArray(value)){
				const panel=config.panels.find(p=>p.id===id);
				if(panel){
					const selected=value.filter(v=>typeof v==='number'&&panel.plugins.some(plugin=>plugin.id===v));
					await this.channel.setProperty('/panels/panel-'+id+'/plugin-ids',panel.plugins.filter(p=>!selected.includes(p.id)).map(p=>p.id));
					// xfce_panel_plugin_provider_removed: launcher_plugin_removed deletes its desktop files
					for(const item of selected)await this.launchers.get(item)?.removed();
					for(const item of selected)await this.channel.resetProperty('/plugins/plugin-'+item,true);
				}
			}else if(action==='reorder-items'&&Array.isArray(value)&&value.every(v=>typeof v==='number'))await reorderItems(config,this.channel,id,value);
			return;
		}
		if(message.type==='panel-file-list'){
			const req=message.payload as {id:number;path:string;generation:number};
			if(!this.config.panels.some(p=>p.id===req.id)||typeof req.path!=='string')return;
			const entries=await listGuestDirectory(this.ctx.services.fs,req.path);
			this.ctx.send('panel-file-list',{id:req.id,path:req.path,generation:req.generation,entries} as unknown as CloneValue);
			return;
		}
		if (message.type === 'plugin-file-list') {
			const req=message.payload as {id:number;path:string;generation:number;folder:boolean};
			const plugin=this.config.panels.flatMap(panel=>panel.plugins).find(plugin=>plugin.id===req.id);
			if (!plugin || (plugin.name!=='directorymenu'&&plugin.name!=='applicationsmenu'&&plugin.name!=='docklike') || typeof req.path!=='string') return;
			const entries=await listGuestDirectory(this.ctx.services.fs,req.path,{foldersOnly:req.folder===true});
			this.ctx.send('plugin-file-list',{id:req.id,path:req.path,generation:req.generation,entries} as unknown as CloneValue);
			return;
		}
		if(message.type==='plugin-help') {
			const plugin=this.config.panels.flatMap(panel=>panel.plugins).find(plugin=>plugin.id===payload.id);
			// panel_utils_help_button_clicked: panel_utils_show_help with the
			// plugin's name (xfce_panel_plugin_get_name) as the page
			if(plugin?.name) (await this.ensureCore())?.application.host.showHelp(plugin.name,null);
			return;
		}
		if (message.type === 'plugin-property') {
			const change = message.payload as {id: number; key?: string; value?: unknown};
			const plugin = this.config.panels.flatMap(panel => panel.plugins).find(plugin => plugin.id === change.id);
			if (!plugin?.name || typeof change.key !== 'string') return;
			// actions-dialog items store: JSON rows [{visible,name}] in store order
			if (plugin.name==='actions'&&change.key==='items'&&typeof change.value==='string') {
				const rows:unknown=JSON.parse(change.value);
				if(Array.isArray(rows))await this.actions.get(plugin.id)?.configureStore(rows.filter((r):r is {visible:boolean;name:string}=>typeof r?.name==='string'&&typeof r?.visible==='boolean'));
				return;
			}
			const spec = validatePluginProperty(plugin.name, change.key, change.value);
			if (spec) await this.channel.setProperty('/plugins/plugin-' + plugin.id + '/' + change.key, change.value as boolean | string | number, spec.type);
			return;
		}
		if (message.type !== 'plugin-event') return;
		// whiskermenu runs its intents in its own order: a confirm dialog's
		// answer comes as a later plugin-event while the intent waits
		const whisker=this.whiskers.get(payload.id);
		if(whisker&&typeof payload.event==='string'){void whisker.handle(payload.event,payload.value).catch(error=>this.ctx.send('error',String(error)));return;}
		const dock=this.docklikes.get(payload.id);
		if(dock&&typeof payload.event==='string'&&typeof payload.value==='string'){
			const args:unknown=JSON.parse(payload.value);
			if(Array.isArray(args))await dock.event(payload.event,args);
			return;
		}
		const directory=this.directories.get(payload.id);
		if(directory&&typeof payload.value==='string'){
			if(payload.event==='directory-load'){
				const items=await directory.menuLoad(payload.value);
				this.ctx.send('directory-menu',{id:payload.id,path:payload.value,items} as unknown as CloneValue);
			} else if(payload.event==='directory-action'){
				const [action,path]=JSON.parse(payload.value);
				if(action==='new-folder'||action==='new-document'){
					const date=new Date(),pad=(n:number)=>String(n).padStart(2,'0');
					const initial=date.getFullYear()+'-'+pad(date.getMonth()+1)+'-'+pad(date.getDate())+' '+pad(date.getHours())+':'+pad(date.getMinutes())+':'+pad(date.getSeconds());
					this.ctx.send('directory-create',{id:payload.id,path,folder:action==='new-folder',initial});
				}else await directory.activate(action,path);
			}else if(payload.event==='directory-create'){
				const [path,name,folder,open]=JSON.parse(payload.value);
				await directory.create(path,name,folder,open);
			}
		}
		const launcher=this.launchers.get(payload.id);
		if(launcher&&typeof payload.event==='string'){
			const reply=await launcher.handleEvent(payload.event,payload.value);
			if(reply)this.ctx.send(reply.type,reply.payload as unknown as CloneValue);
		}
		const action=this.actions.get(payload.id);
		// the confirmation answer arrives as a later message, so the
		// activation must not hold the serialized receive queue
		if(action&&payload.event==='activate'&&typeof payload.value==='string')void action.actionActivate(payload.value).catch(error=>this.ctx.send('error',String(error)));
		if(action&&payload.event==='confirmation'&&typeof payload.value==='boolean')action.respond(payload.value);
		const tray=this.trays.get(payload.id);
		if(tray&&typeof payload.event==='string'&&typeof payload.value==='string')await tray.event(payload.event,payload.value);
		const pager = this.pagers.get(payload.id);
		if (pager && typeof payload.value === 'number') {
			if (payload.event === 'workspace') await pager.workspaceButtonToggled(payload.value);
			if (payload.event === 'scroll') await pager.scrollEvent(0,payload.value);
		} else if (pager && payload.event === 'move-window' && typeof payload.value === 'string') {
			const move = JSON.parse(payload.value) as { id?: unknown; workspace?: unknown; x?: unknown; y?: unknown };
			if (typeof move.id === 'string' && typeof move.workspace === 'number') {
				await pager.moveWindow(
					move.id,
					move.workspace,
					typeof move.x === 'number' ? move.x : undefined,
					typeof move.y === 'number' ? move.y : undefined
				);
			}
		}
		const windowMenu = this.windowMenus.get(payload.id);
		if (windowMenu) {
			if (payload.event === 'workspace' && typeof payload.value === 'number') await windowMenu.workspaceItemActive(payload.value);
			if (payload.event === 'workspace-add') await windowMenu.workspaceAdd();
			if (payload.event === 'style-updated' && typeof payload.value === 'string') {
				windowMenu.styleUpdated(JSON.parse(payload.value));
				this.sendPlugin(payload.id, { name: 'windowmenu', state: windowMenu.snapshot() });
			}
			if (payload.event === 'workspace-remove') await windowMenu.workspaceRemove();
			if (payload.event === 'window' && typeof payload.value === 'string') {
				const [id, button]: unknown[] = JSON.parse(payload.value);
				if (typeof id === 'string' && typeof button === 'number') await windowMenu.windowItemActivate(id, button);
			}
			// an item of the XfwWindowActionMenu the view popped up for a window
			if (payload.event === 'window-action' && typeof payload.value === 'string') {
				const [id, item]: unknown[] = JSON.parse(payload.value);
				const action = xfwWindowActionParse(item);
				if (typeof id === 'string' && action) windowMenu.windowAction(id, action);
			}
		}
		const show = this.showDesktop.get(payload.id);
		if (show) {
			switch (payload.event) {
				case 'toggled': await show.toggled(payload.value === true); break;
				case 'enter': show.enter(); break;
				case 'leave': await show.leave(); break;
				case 'drag-motion': show.dragMotion(); break;
				case 'drag-leave': show.dragLeave(); break;
			}
		}
		if (typeof payload.event === 'string' && typeof payload.value === 'string')
			await this.tasklists.get(payload.id)?.event(payload.event, payload.value);
		await this.clocks.get(payload.id)?.event(payload.event, payload.value);
		if (payload.event === 'activate' && typeof payload.value === 'string') {
			if (!this.postPaintStarted) this.runPostPaintWork();
			await this.pendingMenuPopulations.get(payload.id);
			await this.applicationsMenu.get(payload.id)?.activate(payload.value);
		}
		// the applicationsmenu dialog's Edit Menu button
		if (payload.event === 'edit-menu') {
			const failed = await this.applicationsMenu.get(payload.id)?.configureEdit();
			if (failed) this.ctx.send('plugin-error', failed);
		}
	}

	async dispose(): Promise<void> {
		this.disposed = true;
		for (const remove of this.subscriptions.splice(0)) remove();
		// panel_application_destroy_dialogs and finalize (SAVE_PLUGIN_PROVIDERS)
		// run before the plugins go
		const core=this.core;this.core=undefined;
		try{await core?.dispose();}catch(error){console.error('Native panel finalize',error);}
		this.externals?.dispose();this.externals=undefined;
		for (const plugin of this.showDesktop.values()) plugin.dispose();
		this.showDesktop.clear();
		for (const plugin of this.applicationsMenu.values()) plugin.dispose();
		this.applicationsMenu.clear();
		for (const batch of this.retiredUrlPlugins.splice(0)) for (const plugin of batch) plugin.dispose();
		for (const tasklist of this.tasklists.values()) tasklist.dispose();
		this.tasklists.clear();
		this.pagers.clear();
		this.windowMenus.clear();
		for (const dock of this.docklikes.values()) dock.dispose();
		this.docklikes.clear();
		for (const tray of this.trays.values()) tray.free();
		this.trays.clear();
		for(const action of this.actions.values())action.dispose();this.actions.clear();
		for(const launcher of this.launchers.values())launcher.dispose();this.launchers.clear();
		for(const directory of this.directories.values())directory.dispose();this.directories.clear();
		for(const whisker of this.whiskers.values())whisker.dispose();this.whiskers.clear();
		for (const clock of this.clocks.values()) clock.dispose();
		this.clocks.clear();
	}
}

export async function createWorker(context: WorkerContext,applyDarkMode?:(dark:boolean)=>Promise<void>): Promise<PanelWorker> {
	const worker = new PanelWorker(context,applyDarkMode);
	try {
		await worker.start();
		return worker;
	} catch (error) {
		await worker.dispose();
		throw error;
	}
}
