// xfce4-panel e801d6e2, panel/panel-application.c.
// View-side mounting and widget creation. Only implemented internal plugins
// are accepted. No default switch or wasm suppression until all ten exist.
import type { ProgramMessage, ViewContext, ViewProgram, MonitorInfo, MenuAnchor } from '../../vgtk/index.ts';
import { GtkBox, GtkWidget, GtkDialog, GtkMenu, GtkMenuItem, GtkFileChooserDialog, GtkLabel, GtkSeparator, GtkComboBoxText } from '../../vgtk/index.ts';
import { PanelPreferencesView, AddItemsView } from './panel-preferences-dialog.view.ts';
import { PluginPropertiesView, pluginTitles } from './plugin-properties.view.ts';
import type { ConfiguredPanel, ConfiguredPlugin } from './panel-application.ts';
import type { PanelSnapshot, PanelPluginData } from './panel.worker.ts';
import { PanelWindowView } from './panel-window.view.ts';
import { SnapPosition, AutohideBehavior } from './panel-window.ts';
import { ChildOption } from './panel-itembar.ts';
import { PanelPluginMetrics } from './vgtk-panel/panel-plugin.ts';
import { SeparatorPlugin } from './plugins/separator/separator.ts';
import { SeparatorView } from './plugins/separator/separator.view.ts';
import { ShowDesktopView } from './plugins/showdesktop/showdesktop.view.ts';
import { TasklistView } from './plugins/tasklist/tasklist.view.ts';
import { PagerView } from './plugins/pager/pager.view.ts';
import { SnPluginView } from './plugins/systray/sn-plugin.view.ts';
import { ActionsView, ActionConfirmationView } from './plugins/actions/actions.view.ts';
import type { ActionConfirmation } from './plugins/actions/actions.ts';
import { LauncherView } from './plugins/launcher/launcher.view.ts';
import { DirectoryMenuView, DirectoryCreateView } from './plugins/directorymenu/directorymenu.view.ts';
import type { DirectoryItem } from './plugins/directorymenu/directorymenu.ts';
import { ClockView } from './plugins/clock/clock.view.ts';
import { ApplicationsMenuView } from './plugins/applicationsmenu/applicationsmenu.view.ts';

function chooseMonitor(panel: ConfiguredPanel, monitors: MonitorInfo[]): MonitorInfo | undefined {
	const output = panel.properties['output-name'];
	return monitors.find(monitor => monitor.id === output) ?? monitors.find(monitor => monitor.primary) ?? monitors[0];
}

function anchors(snap: SnapPosition, horizontal: boolean): [MenuAnchor, MenuAnchor] {
	if (horizontal) {
		if ([SnapPosition.S, SnapPosition.SC, SnapPosition.SW, SnapPosition.SE].includes(snap)) return ['north-west', 'south-west'];
		return ['south-west', 'north-west'];
	}
	if ([SnapPosition.E, SnapPosition.EC, SnapPosition.NE, SnapPosition.SE].includes(snap)) return ['north-west', 'north-east'];
	return ['north-east', 'north-west'];
}

// showdesktop/directorymenu size_changed applies the square request to
// XfcePanelPlugin (a container), not the nested relief-none button.
function squarePlugin(button:GtkWidget,size:number):GtkBox {
	const plugin=new GtkBox({visible:true,orientation:'horizontal'});
	plugin.setSizeRequest(size,size);
	plugin.packStart(button,true,true);
	return plugin;
}

export function createView(context: ViewContext): ViewProgram {
	const display = context.display;
	if (!display) throw Error('Native panel requires DisplayHost');
	const panels = new Map<number, PanelWindowView>();
	const showingDesktop = new Map<number, ShowDesktopView>();
	const tasklists = new Map<number, { widget: TasklistView; panel: PanelWindowView }>();
	const pagers = new Map<number, {widget:PagerView; panel:PanelWindowView}>();
	const trays=new Map<number,{widget:SnPluginView;panel:PanelWindowView}>();
	const confirmations=new Map<number,{widget:ActionConfirmationView;unmount:()=>void}>();
	const directories=new Map<number,DirectoryMenuView>();
	const directoryDialogs=new Map<number,{widget:DirectoryCreateView;unmount:()=>void}>();
	const clocks = new Map<number, ClockView>();
	let current: PanelSnapshot | undefined;
	const remotePopups=new Map<number,{remotePopup(pointer?:{clientX:number;clientY:number}):void}>();
	let pointer:{clientX:number;clientY:number}|undefined;
	const recordPointer=(event:PointerEvent)=>{pointer={clientX:event.clientX,clientY:event.clientY};};
	document.addEventListener('pointermove',recordPointer,true);
	let choosePanelDialog:GtkDialog|undefined;
	let activeWindow:import('./panel-window.ts').Rectangle|undefined;
	const propertyDialogs = new Map<number, {widget:PluginPropertiesView; unmount:()=>void}>();
	const popupMenus = new Set<GtkMenu>();
	const fileDialogs=new Map<number,{widget:GtkFileChooserDialog;key:string;unmount:()=>void}>();
	function openFileChooser(plugin:ConfiguredPlugin,key:string,initial:string,folder:boolean) {
		if(!mountTransient)return;
		fileDialogs.get(plugin.id)?.widget.destroy();
		const widget=new GtkFileChooserDialog({title:folder?'Select a Directory':'Select a Menu File',action:folder?'select-folder':'open',visible:true});
		const unmount=mountTransient(widget);
		fileDialogs.set(plugin.id,{widget,key,unmount});
		widget.connect('destroy',()=>{fileDialogs.delete(plugin.id);unmount();});
		widget.connect('folder-requested',(_,path,generation)=>context.send('plugin-file-list',{id:plugin.id,path,generation,folder}));
		widget.connect('response',(_,response)=>{
			if(response===-3){
				const value=widget.getFilename();
				if(value)context.send('plugin-property',{id:plugin.id,key,value});
			}
			widget.destroy();
		});
		widget.requestFolder(folder?initial:initial.slice(0,initial.lastIndexOf('/'))||'/');
		widget.present();
	}
	
	const mountTransient = (context as ViewContext & {mountTransient?:(dialog:GtkDialog)=>()=>void}).mountTransient;
	function openProperties(plugin: ConfiguredPlugin) {
		const existing=propertyDialogs.get(plugin.id);
		if(existing){existing.widget.present();return;}
		if(!mountTransient) {console.error('Native panel requires mountTransient for plugin properties');return;}
		const widget=new PluginPropertiesView(plugin,(key,value)=>context.send('plugin-property',{id:plugin.id,key,value}),
			()=>context.send('plugin-help',{id:plugin.id}),(key,initial,folder)=>openFileChooser(plugin,key,initial,folder));
		const unmount=mountTransient(widget);
		propertyDialogs.set(plugin.id,{widget,unmount});
		widget.connect('destroy',()=>{propertyDialogs.delete(plugin.id);unmount();});
		widget.present();
	}
	let preferences:PanelPreferencesView|undefined;
	let preferencesSelected:number|undefined;
	let addItemsDialog:AddItemsView|undefined;
	let backgroundDialog:GtkFileChooserDialog|undefined;
	function presentTransient(dialog:GtkDialog):void{
		if(!mountTransient){dialog.destroy();return;}
		const unmount=mountTransient(dialog);dialog.connect('destroy',unmount);dialog.present();
	}
	function confirm(title:string,description:string,action:()=>void){
		const dialog=new GtkDialog({title:'Remove',modal:true,visible:true});
		dialog.getContentArea().packStart(new GtkLabel({label:title,visible:true,wrap:true}),false,true);
		dialog.getContentArea().packStart(new GtkLabel({label:description,visible:true,wrap:true}),false,true);
		dialog.addButton('Cancel',-6);dialog.addButton('Remove',-3);
		dialog.connect('response',(_,response)=>{if(response===-3)action();dialog.destroy();});
		presentTransient(dialog);
	}
	function panelAction(event:string,id:number,value?:import('./panel-application.ts').PanelConfigValue){context.send('panel-action',{id,event,value});}
	function addItems(id:number){
		addItemsDialog?.destroy();const dialog=new AddItemsView(name=>panelAction('add-item',id,name));
		addItemsDialog=dialog;dialog.connect('destroy',()=>{addItemsDialog=undefined;});presentTransient(dialog);
	}
	function chooseBackground(id:number,initial:string){
		backgroundDialog?.destroy();const dialog=new GtkFileChooserDialog({title:'Select A Background Image',visible:true});
		backgroundDialog=dialog;dialog.connect('destroy',()=>{backgroundDialog=undefined;});
		dialog.connect('folder-requested',(_,path,generation)=>context.send('panel-file-list',{id,path,generation}));
		dialog.connect('response',(_,response)=>{const value=dialog.getFilename();if(response===-3&&value)context.send('panel-property',{id,key:'background-image',value});dialog.destroy();});
		presentTransient(dialog);dialog.requestFolder(initial.slice(0,initial.lastIndexOf('/'))||'/');
	}
	function openPreferences(id:number){
		if(!current||!mountTransient)return;
		if(preferences){preferences.selectPanel(id);preferences.present();return;}
		const dialog=new PanelPreferencesView(current.config,display!.monitors(),id,{
			change:(id,key,value)=>context.send('panel-property',{id,key,value}),
			action:panelAction,properties:openProperties,confirm,addItems,chooseBackground,
		});
		preferences=dialog;
		dialog.connect('destroy',()=>{preferences=undefined;});presentTransient(dialog);
	}
	function pluginMenu(panelId:number,plugin:ConfiguredPlugin|undefined,event:MouseEvent) {
		const menu=new GtkMenu({'theme-scope':context.themeScope});
		if(plugin){
			const title=new GtkMenuItem({label:pluginTitles[plugin.name??'']??plugin.name,visible:true,sensitive:false});
			menu.append(title);
			const properties=new GtkMenuItem({label:'Properties',visible:true});
			properties.connect('activate',()=>openProperties(plugin));menu.append(properties);
			const remove=new GtkMenuItem({label:'Remove',visible:true});
			remove.connect('activate',()=>confirm('Are you sure that you want to remove "'+(pluginTitles[plugin.name??'']??plugin.name)+'"?','If you remove the item from the panel, it is permanently lost.',()=>panelAction('remove-items',panelId,[plugin.id])));
			menu.append(remove);menu.append(new GtkSeparator({visible:true}));
		}
		const add=new GtkMenuItem({label:'Add New Items...',visible:true});add.connect('activate',()=>addItems(panelId));menu.append(add);
		const pref=new GtkMenuItem({label:'Panel Preferences...',visible:true});pref.connect('activate',()=>openPreferences(panelId));menu.append(pref);
		const view=panels.get(panelId);view?.freezeAutohide();
		popupMenus.add(menu);
		menu.connect('deactivate',()=>{view?.thawAutohide();popupMenus.delete(menu);queueMicrotask(()=>menu.destroy());});
		menu.popupAtPointer(event);
	}
	

	function clear() {
		for(const menu of popupMenus)menu.popdown();popupMenus.clear();
		for(const c of directoryDialogs.values()){c.unmount();c.widget.destroy();}directoryDialogs.clear();directories.clear();
		for(const c of confirmations.values()){c.unmount();c.widget.destroy();}confirmations.clear();
		for (const panel of panels.values()) panel.destroy();
		panels.clear();remotePopups.clear();
		showingDesktop.clear();
		clocks.clear();
		pagers.clear();
		trays.clear();
		tasklists.clear();
	}

	function render(snapshot: PanelSnapshot) {
		clear();
		current = snapshot;
		preferences?.updateSnapshot(snapshot.config,display!.monitors());
		if(preferencesSelected!==undefined&&snapshot.config.panels.some(p=>p.id===preferencesSelected)){preferences?.selectPanel(preferencesSelected);preferencesSelected=undefined;}
		for(const [id,dialog] of propertyDialogs){
			const plugin=snapshot.config.panels.flatMap(panel=>panel.plugins).find(plugin=>plugin.id===id);
			if(plugin)dialog.widget.updateProperties(plugin.properties);else dialog.widget.destroy();
		}
		for (const panel of snapshot.config.panels) {
			const monitor = chooseMonitor(panel, display!.monitors());
			if (!monitor) continue;
			const view = new PanelWindowView('native-panel-' + panel.id, display!, monitor, value => {
				context.send('position', { id: panel.id, value });
			});
			panels.set(panel.id, view);
			view.element.addEventListener('contextmenu',event=>{
				if(event.defaultPrevented)return;event.preventDefault();pluginMenu(panel.id,undefined,event);
			});
			const props = panel.properties;
			const number = (key: string, fallback: number) => typeof props[key] === 'number' ? Number(props[key]) : fallback;
			const model = view.model;
			model.mode = number('mode', 0);
			model.length = number('length', 10) / 100;
			model.positionLocked = props['position-locked'] === true;
			model.lengthAdjust = props['length-adjust'] !== false;
			model.strutsEnabled = props['enable-struts'] !== false;
			model.autohideBehavior = Math.min(number('autohide-behavior', 0), AutohideBehavior.Always);
			if (typeof props.position === 'string') model.setPosition(props.position);
			view.itembar.model.size = number('size', 48);
			view.itembar.model.nrows = number('nrows', 1);
			const metrics = new PanelPluginMetrics(view.itembar.model.size, view.itembar.model.nrows, number('icon-size', 0), model.mode);
			for (const plugin of panel.plugins) {
				const data = snapshot.data[plugin.id];
				if (!data) throw Error('Missing data for native plugin ' + plugin.id);
				const send = (event: string, value?: boolean | string | number) => context.send('plugin-event', { id: plugin.id, event, value });
				if (data.name === 'separator') {
					const separator = new SeparatorPlugin();
					separator.expand = plugin.properties.expand === true;
					if (typeof plugin.properties.style === 'number') separator.setStyle(plugin.properties.style);
					if (typeof plugin.properties.size === 'number') separator.size = plugin.properties.size;
					view.itembar.insert(plugin.id, new SeparatorView(separator, model.horizontal, metrics.getSize()), separator.expand ? ChildOption.Expand : ChildOption.None);
				} else if (data.name === 'showdesktop') {
					const widget = new ShowDesktopView(Math.trunc(metrics.getSize() / metrics.nrows), metrics.getIconSize(), data.icon, send);
					widget.update(data.active, data.tooltip);
					showingDesktop.set(plugin.id, widget);
					view.itembar.insert(plugin.id, squarePlugin(widget,Math.trunc(metrics.getSize()/metrics.nrows)), ChildOption.Small);
				} else if (data.name === 'applicationsmenu') {
					const [widgetAnchor, menuAnchor] = anchors(model.snapPosition, model.horizontal);
					const small = plugin.properties.small === true;
					const widget = new ApplicationsMenuView({
						title: typeof plugin.properties['button-title'] === 'string' ? plugin.properties['button-title'] : 'Applications',
						showTitle: plugin.properties['show-button-title'] !== false,
						iconName: typeof plugin.properties['button-icon'] === 'string' ? plugin.properties['button-icon'] : 'org.xfce.panel.applicationsmenu',
						iconUrl: data.icon,
						iconSize: metrics.getIconSize() * (small ? 1 : metrics.nrows),
						mode: model.mode, nodes: data.nodes, widgetAnchor, menuAnchor,
					}, id => send('activate', id), active=>active?view.freezeAutohide():view.thawAutohide());
					view.itembar.insert(plugin.id, widget, small ? ChildOption.Small : ChildOption.None);remotePopups.set(plugin.id,widget);
				} else if (data.name === 'tasklist') {
					const [widgetAnchor, menuAnchor] = anchors(model.snapPosition, model.horizontal);
					const widget = new TasklistView(metrics.getSize(), metrics.nrows, model.mode, metrics.getIconSize(), plugin.properties['show-labels'] !== false, plugin.properties['flat-buttons'] === true, plugin.properties['show-tooltips'] !== false, widgetAnchor, menuAnchor, send, plugin.properties['show-handle'] !== false);
					widget.update(data.buttons);
					view.itembar.insert(plugin.id, widget, ChildOption.Expand);
					tasklists.set(plugin.id, { widget, panel: view });
				} else if (data.name === 'pager') {
					const widget = new PagerView(model.mode,metrics.getSize(),send);
					widget.update(data.state);
					view.itembar.insert(plugin.id,widget,ChildOption.None);
					pagers.set(plugin.id,{widget,panel:view});
				} else if (data.name === 'systray') {
					const widget=new SnPluginView(plugin.properties,metrics.getSize(),metrics.nrows,metrics.getIconSize(),model.horizontal,send,()=>view.relayout());
					widget.update(data.state);view.itembar.insert(plugin.id,widget,ChildOption.None);trays.set(plugin.id,{widget,panel:view});
				} else if (data.name === 'actions') {
					const [a,b]=anchors(model.snapPosition,model.horizontal);
					view.itembar.insert(plugin.id,new ActionsView(data.state,model.mode,metrics.getSize(),metrics.nrows,metrics.getIconSize(),a,b,name=>send('activate',name)),ChildOption.None);
				} else if (data.name === 'launcher') {
					const [a,b]=anchors(model.snapPosition,model.horizontal);
					const widget=new LauncherView(data.state,model.mode,metrics.getSize(),metrics.nrows,metrics.getIconSize(),a,b,send);
					view.itembar.insert(plugin.id,widget,data.state.showLabel&&model.mode===2?ChildOption.None:ChildOption.Small);remotePopups.set(plugin.id,widget);
				} else if(data.name==='directorymenu'){
					const [a,b]=anchors(model.snapPosition,model.horizontal);
					const widget=new DirectoryMenuView(data.state,Math.trunc(metrics.getSize()/metrics.nrows),metrics.getIconSize(),a,b,send);
					view.itembar.insert(plugin.id,squarePlugin(widget,Math.trunc(metrics.getSize()/metrics.nrows)),ChildOption.Small);directories.set(plugin.id,widget);remotePopups.set(plugin.id,widget);
				} else if (data.name === 'clock') {
					const angle = model.mode === 1 && plugin.properties['rotate-vertically'] !== false ? 270 : 0;
					let mounted = false;
					const widget = new ClockView(angle, () => { if (mounted) view.relayout(); },metrics.getSize(),model.horizontal);
					widget.update(data.state);
					view.itembar.insert(plugin.id, widget, ChildOption.None);
					mounted = true;
					clocks.set(plugin.id, widget);
				}
				if (plugin.name) {
					view.itembar.getWidget(plugin.id)?.element.addEventListener('contextmenu',event=>{
						if ((plugin.name==='tasklist'||plugin.name==='systray')&&!event.ctrlKey) return;
						event.preventDefault();event.stopPropagation();pluginMenu(panel.id,plugin,event);
					});
				}
			}
			view.relayout();view.configureAutohide(number('enter-opacity',100),number('leave-opacity',100),number('popdown-speed',25));view.activeWindowChanged(activeWindow);
		}
	}

	const unsubscribe = display.subscribe(monitors => {
		if (!current) return;
		for (const config of current.config.panels) {
			const monitor = chooseMonitor(config, monitors);
			if (monitor) panels.get(config.id)?.updateMonitor(monitor);
		}
	});
	context.send('ready');
	return {
		receive(message: ProgramMessage) {
			if(message.type==='open-preferences'||message.type==='open-items'){
				const {id}=message.payload as unknown as {id:number};
				if(message.type==='open-preferences')openPreferences(id);else addItems(id);
			}
			if(message.type==='remote-popup'){
				const {id,atPointer}=message.payload as unknown as {id:number;atPointer:boolean};
				remotePopups.get(id)?.remotePopup(atPointer?pointer:undefined);
			}
			if(message.type==='choose-panel'&&current){
				choosePanelDialog?.destroy();
				const {name,args}=message.payload as unknown as {name:string;args:string[]};
				const dialog=new GtkDialog({title:'Choose Panel',modal:true,visible:true});
				choosePanelDialog=dialog;
				dialog.getContentArea().packStart(new GtkLabel({label:'Please choose a panel for the new plugin:',visible:true}),false,true);
				const combo=new GtkComboBoxText({visible:true});
				for(const panel of current.config.panels)combo.append(String(panel.id),'Panel '+panel.id);
				combo.setProperty('active',0);dialog.getContentArea().packStart(combo,false,true);
				dialog.addButton('Cancel',-6);dialog.addButton('Add',-3);
				dialog.connect('response',(_,response)=>{if(response===-3)context.send('choose-panel',{id:Number(combo.getProperty('active-id')),name,args});dialog.destroy();});
				dialog.connect('destroy',()=>{choosePanelDialog=undefined;});presentTransient(dialog);
			}
			if(message.type==='active-window'){activeWindow=message.payload as unknown as import('./panel-window.ts').Rectangle|undefined;for(const panel of panels.values())panel.activeWindowChanged(activeWindow);}
			if (message.type === 'snapshot') render(message.payload as unknown as PanelSnapshot);
			if (message.type === 'plugin-state') {
				const payload = message.payload as unknown as { id: number; data: PanelPluginData };
				if (payload.data.name === 'showdesktop') showingDesktop.get(payload.id)?.update(payload.data.active, payload.data.tooltip);
				if (payload.data.name === 'pager') {
					const pager = pagers.get(payload.id);
					pager?.widget.update(payload.data.state);
					pager?.panel.relayout();
				}
				if(payload.data.name==='systray'){const tray=trays.get(payload.id);tray?.widget.update(payload.data.state);tray?.panel.relayout();}
				if (payload.data.name === 'clock') clocks.get(payload.id)?.update(payload.data.state);
				if (payload.data.name === 'tasklist') {
					const tasklist = tasklists.get(payload.id);
					tasklist?.widget.update(payload.data.buttons);
					tasklist?.panel.relayout();
				}
			}
			if(message.type==='preferences-select'){
				const {id}=message.payload as unknown as {id:number};preferencesSelected=id;
				if(current?.config.panels.some(p=>p.id===id)){preferences?.selectPanel(id);preferencesSelected=undefined;}
			}
			if(message.type==='panel-file-list'){
				const {path,generation,entries}=message.payload as unknown as {path:string;generation:number;entries:import('../../vgtk/platform/choosers.ts').GuestFileEntry[]};
				backgroundDialog?.setDirectory(path,entries,generation);
			}
			if(message.type==='plugin-file-list'){
				const {id,path,generation,entries}=message.payload as unknown as {id:number;path:string;generation:number;entries:import('../../vgtk/platform/choosers.ts').GuestFileEntry[]};
				fileDialogs.get(id)?.widget.setDirectory(path,entries,generation);
			}
			if(message.type==='directory-menu'){
				const {id,path,items}=message.payload as unknown as {id:number;path:string;items:DirectoryItem[]};
				directories.get(id)?.updateMenu(path,items);
			}
			if(message.type==='directory-create'){
				const {id,path,folder,initial}=message.payload as unknown as {id:number;path:string;folder:boolean;initial:string};
				const old=directoryDialogs.get(id);if(old){old.unmount();old.widget.destroy();}
				const monitor=display!.monitors().find(m=>m.primary)??display!.monitors()[0];if(!monitor)return;
				const widget=new DirectoryCreateView(folder,initial,(name,open)=>{
					const current=directoryDialogs.get(id);if(current){current.unmount();current.widget.destroy();directoryDialogs.delete(id);}
					if(name)context.send('plugin-event',{id,event:'directory-create',value:JSON.stringify([path,name,folder,open])});
				});
				const unmount=display!.mountPopup('directory-create-'+id,widget.element,monitor.id);
				widget.element.style.position='fixed';widget.element.style.left=(monitor.x+monitor.width/2)+'px';widget.element.style.top=(monitor.y+monitor.height/2)+'px';widget.element.style.transform='translate(-50%,-50%)';
				directoryDialogs.set(id,{widget,unmount});widget.present();
			}
			if(message.type==='action-confirmation'){
				const {id,state}=message.payload as unknown as {id:number;state:ActionConfirmation|null};
				const old=confirmations.get(id);
				if(!state){if(old){old.unmount();old.widget.destroy();confirmations.delete(id);}return;}
				if(old){old.widget.updateConfirmation(state);return;}
				const monitor=display!.monitors().find(m=>m.primary)??display!.monitors()[0];
				if(!monitor)return;
				const widget=new ActionConfirmationView(state,accept=>context.send('plugin-event',{id,event:'confirmation',value:accept}));
				const unmount=display!.mountPopup('panel-confirm-'+id,widget.element,monitor.id);
				widget.element.style.position='fixed';widget.element.style.left=(monitor.x+monitor.width/2)+'px';widget.element.style.top=(monitor.y+monitor.height/2)+'px';widget.element.style.transform='translate(-50%,-50%)';
				confirmations.set(id,{widget,unmount});widget.present();
			}
			if (message.type === 'error') console.error('Native panel:', message.payload);
		},
		dispose() { document.removeEventListener('pointermove',recordPointer,true);choosePanelDialog?.destroy();unsubscribe(); clear();preferences?.destroy();addItemsDialog?.destroy();backgroundDialog?.destroy(); for(const dialog of fileDialogs.values())dialog.widget.destroy();fileDialogs.clear();for(const dialog of propertyDialogs.values())dialog.widget.destroy();propertyDialogs.clear(); },
	};
}
