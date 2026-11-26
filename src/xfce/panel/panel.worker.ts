// xfce4-panel e801d6e2, panel/panel-application.c.
// Worker owns xfconf configuration, plugin I/O and timers. Incomplete
// plugin sets explicitly fail; no wrapper process is started.
import type { CloneValue, ProgramMessage, WorkerContext, WorkerProgram } from '../../vgtk/index.ts';
import type { XfconfChannel } from '../../vgtk/platform/index.ts';
import { loadReal, type PanelConfiguration, type PanelProperties } from './panel-application.ts';
import { listGuestDirectory } from '../../vgtk/platform/choosers.ts';
import {validatePanelProperty} from './panel-preferences-properties.ts';
import {addPanel,removePanel,addItem,removeItem,reorderItems} from './panel-mutations.ts';
import { validatePluginProperty } from './plugin-properties.ts';
import { implementedPluginNames } from './panel-module.ts';
import { ShowDesktopPlugin } from './plugins/showdesktop/showdesktop.ts';
import { ApplicationsMenuPlugin, type ApplicationsMenuNode } from './plugins/applicationsmenu/applicationsmenu.ts';
import { ClockPlugin, type ClockState } from './plugins/clock/clock.ts';
import { guestLocalTimezone } from './plugins/clock/clock-time.ts';
import { TasklistWidget, type TaskButton } from './plugins/tasklist/tasklist-widget.ts';
import { PagerPlugin, type PagerState } from './plugins/pager/pager.ts';
import { SnPlugin, type SnState } from './plugins/systray/sn-plugin.ts';
import { SnConfig } from './plugins/systray/sn-config.ts';
import { SnWatcher } from './plugins/systray/sn-watcher.ts';
import { ActionsPlugin, type ActionsState } from './plugins/actions/actions.ts';
import { LauncherPlugin, type LauncherState } from './plugins/launcher/launcher.ts';
import { DirectoryMenuPlugin, type DirectoryState } from './plugins/directorymenu/directorymenu.ts';
import { PanelPluginMetrics } from './vgtk-panel/panel-plugin.ts';

export type PanelPluginData =
	| { name: 'separator' }
	| { name: 'showdesktop'; icon: string; active: boolean; tooltip?: string }
	| { name: 'applicationsmenu'; icon: string; nodes: ApplicationsMenuNode[] }
	| { name: 'clock'; state: ClockState }
	| { name: 'tasklist'; buttons: TaskButton[] }
	| { name: 'pager'; state: PagerState }
	| {name:'systray';state:SnState}
	| {name:'actions';state:ActionsState}
	| {name:'launcher';state:LauncherState}
	| {name:'directorymenu';state:DirectoryState};

export interface PanelSnapshot {
	config: PanelConfiguration;
	data: Record<number, PanelPluginData>;
}

export class PanelWorker implements WorkerProgram {
	private readonly channel: XfconfChannel;
	private readonly showDesktop = new Map<number, ShowDesktopPlugin>();
	private readonly applicationsMenu = new Map<number, ApplicationsMenuPlugin>();
	private readonly tasklists = new Map<number, TasklistWidget>();
	private readonly pagers = new Map<number, PagerPlugin>();
	private readonly trays = new Map<number, SnPlugin>();
	private readonly actions=new Map<number,ActionsPlugin>();
	private readonly launchers=new Map<number,LauncherPlugin>();
	private readonly directories = new Map<number, DirectoryMenuPlugin>();
	private readonly clocks = new Map<number, ClockPlugin>();
	private data: Record<number, PanelPluginData> = {};
	private config: PanelConfiguration = { panels: [], darkMode: false };
	private subscriptions: (() => void)[] = [];
	private disposed = false;
	private watcher?:SnWatcher;
	private traySubscription?:()=>void;
	private queue: Promise<void> = Promise.resolve();

	constructor(private readonly ctx: WorkerContext,private readonly applyDarkMode?:(dark:boolean)=>Promise<void>) {
		this.channel = ctx.services.xfconf.channel('xfce4-panel');
	}

	private sendActiveWindow():void {
		const window=this.ctx.services.windows.list().find(window=>window.active&&!window.minimized);
		this.ctx.send('active-window',window?{x:window.x,y:window.y,width:window.width,height:window.height}:null);
	}
	get darkMode():boolean{return this.config.darkMode;}

	private sendSnapshot(): void {
		if (this.disposed) return;
		this.ctx.send('snapshot', { config: this.config, data: this.data } as unknown as CloneValue);
	}

	private sendPlugin(id: number, data: PanelPluginData): void {
		if (this.disposed) return;
		this.data[id] = data;
		this.ctx.send('plugin-state', { id, data } as unknown as CloneValue);
	}

	async start(): Promise<void> {
		await this.load();
		const changed = () => {
			this.queue = this.queue.then(() => this.load()).catch(error => {
				if (!this.disposed) this.ctx.send('error', String(error));
			});
		};
		const handler = this.channel.connect('property-changed', changed);
		this.subscriptions.push(() => this.channel.disconnect(handler));
		this.subscriptions.push(this.ctx.services.icons.subscribe(changed));
		this.subscriptions.push(this.ctx.services.garcon.subscribe(changed));

		this.subscriptions.push(this.ctx.services.windows.subscribe(event => {
			this.sendActiveWindow();
			if (event.type === 'showing-desktop-changed')
				for (const plugin of this.showDesktop.values()) plugin.showDesktopChanged();
			for (const [id, plugin] of this.tasklists) this.sendPlugin(id, { name: 'tasklist', buttons: plugin.snapshot() });
			if (event.type === 'workspace-changed' || event.type === 'workspaces-changed')
				for (const [id, plugin] of this.pagers) this.sendPlugin(id, { name: 'pager', state: plugin.snapshot() });
		}));
	}

	private async load(): Promise<void> {
		if (this.disposed) return;
		const config = loadReal(await this.channel.getProperties('/') as PanelProperties);
		for (const panel of config.panels) {
			for (const plugin of panel.plugins) {
				if (!(implementedPluginNames as readonly (string | null)[]).includes(plugin.name))
					throw Error('Native panel plugin not implemented: ' + plugin.name + '-' + plugin.id);
			}
		}
		if (!config.panels.length) throw Error('Native panel has no configured panels; migration is not implemented');
		const trayConfigured=config.panels.some(panel=>panel.plugins.some(plugin=>plugin.name==='systray'));
		if(trayConfigured&&!this.watcher){
			const watcher=new SnWatcher(this.ctx.services.bus);
			await watcher.start();
			if(this.disposed){await watcher.dispose();return;}
			this.watcher=watcher;
			this.traySubscription=this.ctx.services.statusIcons.subscribe(()=>{
				this.queue=this.queue.then(async()=>{if(!this.disposed)for(const [id,tray] of this.trays)this.sendPlugin(id,{name:'systray',state:await tray.snapshot()});}).catch(error=>this.ctx.send('error',String(error)));
			});
		}else if(!trayConfigured&&this.watcher){
			this.traySubscription?.();this.traySubscription=undefined;
			const watcher=this.watcher;this.watcher=undefined;
			await watcher.dispose();
		}

		const showDesktop = new Map<number, ShowDesktopPlugin>();
		const applicationsMenu = new Map<number, ApplicationsMenuPlugin>();
		const tasklists = new Map<number, TasklistWidget>();
		const pagers = new Map<number, PagerPlugin>();
		const trays = new Map<number,SnPlugin>();
		const actions=new Map<number,ActionsPlugin>();
		const launchers=new Map<number,LauncherPlugin>();
		const directories = new Map<number, DirectoryMenuPlugin>();
		const clocks = new Map<number, ClockPlugin>();
		const data: Record<number, PanelPluginData> = {};
		const scale = this.ctx.services.display.monitors().find(monitor => monitor.primary)?.scale ?? 1;
		for (const panel of config.panels) {
			const number = (key: string, fallback: number) => typeof panel.properties[key] === 'number' ? Number(panel.properties[key]) : fallback;
			const metrics = new PanelPluginMetrics(number('size', 48), number('nrows', 1), number('icon-size', 0), number('mode', 0));
			for (const plugin of panel.plugins) {
				if (plugin.name === 'separator') data[plugin.id] = { name: 'separator' };
				else if (plugin.name === 'showdesktop') {
					const icon = (await this.ctx.services.icons.lookup('org.xfce.panel.showdesktop', metrics.getIconSize(), scale))?.url ?? '';
					const state = new ShowDesktopPlugin(this.ctx.services.windows, () => {
						this.sendPlugin(plugin.id, { name: 'showdesktop', icon, active: state.active, tooltip: state.updateTooltip() });
					});
					state.showOnHover = plugin.properties['show-on-hover'] === true;
					state.showTooltip = plugin.properties['show-tooltip'] !== false;
					showDesktop.set(plugin.id, state);
					data[plugin.id] = { name: 'showdesktop', icon, active: state.active, tooltip: state.updateTooltip() };
				} else if (plugin.name === 'applicationsmenu') {
					const state = new ApplicationsMenuPlugin(this.ctx.services, plugin.properties);
					const name = typeof plugin.properties['button-icon'] === 'string' ? plugin.properties['button-icon'] : 'org.xfce.panel.applicationsmenu';
					const iconSize = metrics.getIconSize() * (plugin.properties.small === true ? 1 : metrics.nrows);
					const icon = (await this.ctx.services.icons.lookup(name, iconSize, scale))?.url ?? '';
					const nodes = await state.setGarconMenu(scale);
					applicationsMenu.set(plugin.id, state);
					data[plugin.id] = { name: 'applicationsmenu', icon, nodes };
				} else if (plugin.name === 'tasklist') {
					const tasklist = new TasklistWidget(this.ctx.services.windows, plugin.properties);
					tasklists.set(plugin.id, tasklist);
					data[plugin.id] = { name: 'tasklist', buttons: tasklist.snapshot() };
				} else if (plugin.name === 'pager') {
					const pager = new PagerPlugin(this.ctx.services.windows, plugin.properties);
					pagers.set(plugin.id, pager);
					data[plugin.id] = {name:'pager',state:pager.snapshot()};
				} else if (plugin.name === 'systray') {
					const tray=new SnPlugin(new SnConfig(plugin.properties,metrics.getSize(),metrics.nrows,metrics.getIconSize()),this.ctx.services.statusIcons,this.ctx.services.icons,scale);
					trays.set(plugin.id,tray);data[plugin.id]={name:'systray',state:await tray.snapshot()};
				} else if (plugin.name === 'actions') {
					const action=new ActionsPlugin(this.ctx.services,plugin.properties,scale,metrics.getIconSize(),state=>this.ctx.send('action-confirmation',{id:plugin.id,state} as unknown as CloneValue),message=>this.ctx.send('error',message));
					actions.set(plugin.id,action);data[plugin.id]={name:'actions',state:await action.snapshot()};
				} else if (plugin.name === 'launcher') {
					const launcher=new LauncherPlugin(this.ctx.services,plugin.id,plugin.properties,scale,metrics.getIconSize(),async(keys,expected)=>{
						const path='/plugins/plugin-'+plugin.id+'/items';
						const current=await this.channel.getProperty(path);
						if(JSON.stringify(current)===JSON.stringify(expected))await this.channel.setProperty(path,keys);
					});
					await launcher.itemsLoad();launchers.set(plugin.id,launcher);data[plugin.id]={name:'launcher',state:await launcher.snapshot()};
				} else if (plugin.name === 'directorymenu') {
					const directory=new DirectoryMenuPlugin(this.ctx.services,plugin.properties,scale,metrics.getIconSize());
					directories.set(plugin.id,directory);data[plugin.id]={name:'directorymenu',state:await directory.snapshot()};
				} else if (plugin.name === 'clock') {
					const env = this.ctx.services.env;
					const rawLocale = env?.LC_ALL || env?.LC_TIME || env?.LANG || 'C';
					let locale = rawLocale.split('.')[0].split('@')[0].replace('_', '-');
					if (locale === 'C' || locale === 'POSIX') locale = 'en-US';
					try { new Intl.DateTimeFormat(locale); } catch { locale = 'en-US'; }
					const timezone=String(plugin.properties.timezone||await guestLocalTimezone(env,this.ctx.services.fs));
					const clock = new ClockPlugin({...plugin.properties,timezone}, locale, state => {
						this.sendPlugin(plugin.id, { name: 'clock', state });
					});
					clocks.set(plugin.id, clock);
					data[plugin.id] = { name: 'clock', state: clock.snapshot() };
				}
			}
		}
		if (this.disposed) {
			for (const plugin of showDesktop.values()) plugin.dispose();
			return;
		}
		for (const plugin of this.showDesktop.values()) plugin.dispose();
		this.showDesktop.clear();
		for (const [id, plugin] of showDesktop) this.showDesktop.set(id, plugin);
		this.applicationsMenu.clear();
		for (const [id, plugin] of applicationsMenu) this.applicationsMenu.set(id, plugin);
		for (const clock of this.clocks.values()) clock.dispose();
		this.clocks.clear();
		for (const [id, clock] of clocks) this.clocks.set(id, clock);
		this.tasklists.clear();
		for (const [id, plugin] of tasklists) this.tasklists.set(id, plugin);
		this.pagers.clear();
		for (const [id, plugin] of pagers) this.pagers.set(id, plugin);
		this.trays.clear();
		for(const [id,tray] of trays)this.trays.set(id,tray);
		for(const action of this.actions.values())action.dispose();
		this.actions.clear();for(const [id,action] of actions)this.actions.set(id,action);
		for(const launcher of this.launchers.values())launcher.dispose();
		this.launchers.clear();for(const [id,launcher] of launchers)this.launchers.set(id,launcher);
		for(const directory of this.directories.values())directory.dispose();
		this.directories.clear();for(const [id,directory] of directories)this.directories.set(id,directory);
		this.data = data;
		if(this.config.panels.length&&this.config.darkMode!==config.darkMode)await this.applyDarkMode?.(config.darkMode);
		this.config = config;
		this.sendSnapshot();
		for (const clock of this.clocks.values()) clock.start();
		for(const launcher of this.launchers.values())await launcher.persistMigratedItems();
	}

	panelId(requested: number): number | undefined {
		return this.config.panels.find(panel=>panel.id===requested)?.id??this.config.panels[0]?.id;
	}
	showDialog(kind:'preferences'|'items',requested:number):void {
		const id=this.panelId(requested);
		if(id!==undefined)this.ctx.send('open-'+kind,{id});
	}
	async addNewItem(name:string,args:string[]):Promise<void>{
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
		for(const launcher of this.launchers.values())await launcher.persistMigratedItems();
	}
	async remoteEvent(pluginName:string,name:string,value:unknown):Promise<boolean>{
		const plugins=this.config.panels.flatMap(panel=>panel.plugins);
		const matching=plugins.filter(plugin=>plugin.name===pluginName);
		if(!matching.length)matching.push(...plugins.filter(plugin=>plugin.name+'-'+plugin.id===pluginName));
		for(const plugin of matching){
			if(plugin.name==='showdesktop'&&name==='show'){
				const show=this.showDesktop.get(plugin.id);
				if(show){await show.toggled(typeof value==='boolean'?value:!show.active);return true;}
			}
			if(name==='popup'&&(plugin.name==='applicationsmenu'||plugin.name==='directorymenu')){
				this.ctx.send('remote-popup',{id:plugin.id,atPointer:value===true});return true;
			}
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

	async receive(message: ProgramMessage): Promise<void> {
		if (message.type === 'ready') {
			this.sendSnapshot();this.sendActiveWindow();
			return;
		}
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
			if(spec)await this.channel.setProperty(req.key==='dark-mode'?'/panels/dark-mode':'/panels/panel-'+req.id+'/'+req.key,req.value as boolean|string|number,spec.type);
			return;
		}
		if(message.type==='panel-action'){
			const id=payload.id;
			const action=payload.event;
			const value=payload.value;
			if(action==='help'){await this.ctx.services.launcher.openUri('https://docs.xfce.org/xfce/xfce4-panel/preferences');return;}
			if(action==='profiles'){await this.ctx.services.launcher.spawn(['xfce4-panel-profiles']);return;}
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
			if (!plugin || (plugin.name!=='directorymenu'&&plugin.name!=='applicationsmenu') || typeof req.path!=='string') return;
			const entries=await listGuestDirectory(this.ctx.services.fs,req.path,{foldersOnly:req.folder===true});
			this.ctx.send('plugin-file-list',{id:req.id,path:req.path,generation:req.generation,entries} as unknown as CloneValue);
			return;
		}
		if(message.type==='plugin-help') {
			const plugin=this.config.panels.flatMap(panel=>panel.plugins).find(plugin=>plugin.id===payload.id);
			if(plugin?.name) await this.ctx.services.launcher.openUri('https://docs.xfce.org/xfce/xfce4-panel/'+(plugin.name==='systray'?'systray':plugin.name));
			return;
		}
		if (message.type === 'plugin-property') {
			const change = message.payload as {id: number; key?: string; value?: unknown};
			const plugin = this.config.panels.flatMap(panel => panel.plugins).find(plugin => plugin.id === change.id);
			if (!plugin?.name || typeof change.key !== 'string') return;
			const spec = validatePluginProperty(plugin.name, change.key, change.value);
			if (spec) await this.channel.setProperty('/plugins/plugin-' + plugin.id + '/' + change.key, change.value as boolean | string | number, spec.type);
			return;
		}
		if (message.type !== 'plugin-event') return;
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
		if(launcher&&typeof payload.value==='string'){
			if(payload.event==='activate')await launcher.itemExec(payload.value);
			if(payload.event==='drop'){
				const [key,uris]=JSON.parse(payload.value);
				if(typeof key==='string'&&Array.isArray(uris)&&uris.every(uri=>typeof uri==='string'))await launcher.itemExec(key,uris);
			}
		}
		const action=this.actions.get(payload.id);
		if(action&&payload.event==='activate'&&typeof payload.value==='string')await action.actionActivate(payload.value);
		if(action&&payload.event==='confirmation'&&typeof payload.value==='boolean')await action.respond(payload.value);
		const tray=this.trays.get(payload.id);
		if(tray&&typeof payload.value==='string'){
			const args:unknown=JSON.parse(payload.value);
			if(Array.isArray(args)&&typeof args[0]==='string'&&typeof args[1]==='number'&&typeof args[2]==='number'){
				if(payload.event==='button'&&typeof args[3]==='number')await tray.buttonRelease(args[0],args[1],args[2],args[3]);
				if(payload.event==='scroll')await tray.scrollEvent(args[0],args[1],args[2]);
			}
		}
		const pager = this.pagers.get(payload.id);
		if (pager && typeof payload.value === 'number') {
			if (payload.event === 'workspace') await pager.workspaceButtonToggled(payload.value);
			if (payload.event === 'scroll') await pager.scrollEvent(0,payload.value);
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
			await this.tasklists.get(payload.id)?.action(payload.event, payload.value);
		if (payload.event === 'activate' && typeof payload.value === 'string')
			await this.applicationsMenu.get(payload.id)?.activate(payload.value);
	}

	async dispose(): Promise<void> {
		this.disposed = true;
		for (const remove of this.subscriptions.splice(0)) remove();
		for (const plugin of this.showDesktop.values()) plugin.dispose();
		this.showDesktop.clear();
		this.applicationsMenu.clear();
		this.tasklists.clear();
		this.pagers.clear();
		this.trays.clear();
		for(const action of this.actions.values())action.dispose();this.actions.clear();
		for(const launcher of this.launchers.values())launcher.dispose();this.launchers.clear();
		for(const directory of this.directories.values())directory.dispose();this.directories.clear();
		for (const clock of this.clocks.values()) clock.dispose();
		this.clocks.clear();
		this.traySubscription?.();this.traySubscription=undefined;
		const watcher=this.watcher;this.watcher=undefined;
		await watcher?.dispose();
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
