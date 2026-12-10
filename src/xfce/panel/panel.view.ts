// xfce4-panel e801d6e2, panel/panel-application.c.
// View-side mounting and widget creation. Only implemented internal plugins
// are accepted. No default switch or wasm suppression until all ten exist.
import type { ProgramMessage, ViewContext, ViewProgram, MonitorInfo, MenuAnchor, CloneValue } from '../../vgtk/index.ts';
import { GtkBox, GtkButton, GtkWidget, GtkDialog, GtkMenu, GtkMenuItem, GtkFileChooserDialog, GtkLabel, GtkSeparator, GtkComboBoxText, GtkMessageDialog } from '../../vgtk/index.ts';
import { createMouseLockIconSvg, isPointerLocked, onPointerLockChange, pointerLockTooltip, togglePointerLock } from '../../dom/pointerLockCursor.ts';
import { PanelDialogsHost, type PanelProfilesPayload } from './panel-preferences-dialog.view.ts';
import type { PanelDialogData } from './panel-item-dialog.ts';
import { PluginPropertiesView, pluginTitles } from './plugin-properties.view.ts';
import type { ConfiguredPanel, ConfiguredPlugin } from './panel-application.ts';
import type { PanelSnapshot, PanelPluginData } from './panel.worker.ts';
import { PanelWindowView } from './panel-window.view.ts';
import { SnapPosition, applyBoundProperties, propertyToXfconf, type PanelWindowProperty, type PanelWindowValue, type PropertyOrigin, type PanelMenuAction } from './panel-window.ts';
import { validatePanelProperty } from './panel-preferences-properties.ts';
import { commandlineArgUri } from './panel-base-window.ts';
import { XfcePanelPluginProviderSignal } from './vgtk-panel/provider.ts';
import { ChildOption } from './panel-itembar.ts';
import { PanelPluginMetrics } from './vgtk-panel/panel-plugin.ts';
import { attachPanelPlugin } from './vgtk-panel/xfce-panel-plugin.view.ts';
import type { XfcePanelPlugin } from './vgtk-panel/xfce-panel-plugin.ts';
import { PanelDialogAutohideLocks, panelUtilsBuilderConnectAutohide } from './panel-utils.view.ts';
import { SeparatorPlugin } from './plugins/separator/separator.ts';
import { SeparatorView } from './plugins/separator/separator.view.ts';
import { ShowDesktopView } from './plugins/showdesktop/showdesktop.view.ts';
import { TasklistView } from './plugins/tasklist/tasklist.view.ts';
import { PagerView } from './plugins/pager/pager.view.ts';
import { SnPluginView } from './plugins/systray/sn-plugin.view.ts';
import { SnDialogView } from './plugins/systray/sn-dialog.view.ts';
import { ActionsView, ActionConfirmationView } from './plugins/actions/actions.view.ts';
import type { ActionConfirmation } from './plugins/actions/actions.ts';
import { LauncherView } from './plugins/launcher/launcher.view.ts';
import { LauncherDialogs } from './plugins/launcher/launcher-dialog.view.ts';
import { DirectoryMenuView, DirectoryCreateView } from './plugins/directorymenu/directorymenu.view.ts';
import { WhiskerMenuViews } from './plugins/whiskermenu/whiskermenu.view.ts';
import type { WhiskerMessage } from './plugins/whiskermenu/whiskermenu-types.ts';
import { WindowMenuView } from './plugins/windowmenu/windowmenu.view.ts';
import { DocklikeView } from './plugins/docklike/docklike.view.ts';
import type { DirectoryItem } from './plugins/directorymenu/directorymenu.ts';
import { ClockView } from './plugins/clock/clock.view.ts';
import { ClockDialogView } from './plugins/clock/clock-dialog.view.ts';
import type { ClockMessage } from './plugins/clock/clock.ts';
import { ApplicationsMenuView } from './plugins/applicationsmenu/applicationsmenu.view.ts';
import { ExternalPluginsView, externalChildOption } from './panel-plugin-external.view.ts';
import { createCoreDialogs } from './panel-dialogs.view.ts';
import { setIconChooserTransport, receiveIconChooserMessage } from './icon-chooser.view.ts';

// the worker's 'active-window' payload, xfw_screen_get_active_window ()
interface ActiveWindowInfo { id: string; x: number; y: number; width: number; height: number; maximized: boolean }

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
class SquarePluginBox extends GtkBox {
	constructor(private readonly squareSize: number) {
		super({ visible: true, orientation: 'horizontal' });
		this.setSizeRequest(squareSize, squareSize);
	}
	override getPreferredWidth() { return { minimum: this.squareSize, natural: this.squareSize }; }
	override getPreferredHeight() { return { minimum: this.squareSize, natural: this.squareSize }; }
}

function squarePlugin(button:GtkWidget,size:number):GtkBox {
	const plugin=new SquarePluginBox(size);
	plugin.packStart(button,true,true);
	return plugin;
}

function sameJson(a: unknown, b: unknown): boolean {
	return a === b || JSON.stringify(a) === JSON.stringify(b);
}

class MouseLockButtonView extends GtkButton {
	private readonly unsubscribe: () => void;
	constructor() {
		super({ visible: true, relief: 'none', name: 'mouse-lock-button' });
		this.addCssClass('panel-convenience-button');
		this.addCssClass('flat');
		this.addCssClass('panel-mouse-lock-button');
		if (typeof document !== 'undefined' && typeof document.createElementNS === 'function') {
			this.element.append(createMouseLockIconSvg(16));
		}
		const sync = (locked: boolean): void => {
			const tip = pointerLockTooltip(locked);
			this.setProperty('tooltip-text', tip);
			this.element.title = tip;
			this.element.setAttribute('aria-label', tip);
			this.element.setAttribute('aria-pressed', locked ? 'true' : 'false');
			this.element.classList.toggle('active', locked);
			this.element.classList.toggle('checked', locked);
		};
		sync(isPointerLocked());
		this.connect('clicked', () => togglePointerLock());
		this.unsubscribe = onPointerLockChange(sync);
	}
	override destroy(): void {
		this.unsubscribe();
		super.destroy();
	}
}

export function createView(context: ViewContext): ViewProgram {
	const display = context.display;
	if (!display) throw Error('Native panel requires DisplayHost');
	const panels = new Map<number, PanelWindowView>();
	const showingDesktop = new Map<number, ShowDesktopView>();
	const applicationsMenus = new Map<number, { widget: ApplicationsMenuView; panel: PanelWindowView }>();
	const tasklists = new Map<number, { widget: TasklistView; panel: PanelWindowView }>();
	const pagers = new Map<number, {widget:PagerView; panel:PanelWindowView}>();
	const trays=new Map<number,{widget:SnPluginView;panel:PanelWindowView}>();
	const actionViews=new Map<number,{widget:ActionsView;panel:PanelWindowView}>();
	const confirmations=new Map<number,{widget:ActionConfirmationView;unmount:()=>void}>();
	const directories=new Map<number,DirectoryMenuView>();
	const windowMenus=new Map<number,{widget:WindowMenuView;panel:PanelWindowView}>();
	const docklikes=new Map<number,{widget:DocklikeView;panel:PanelWindowView}>();
	const directoryDialogs=new Map<number,{widget:DirectoryCreateView;unmount:()=>void}>();
	const clocks = new Map<number, ClockView>();
	let current: PanelSnapshot | undefined;
	const remotePopups=new Map<number,{remotePopup(pointer?:{clientX:number;clientY:number}):void}>();
	let pointer:{clientX:number;clientY:number}|undefined;
	const recordPointer=(event:PointerEvent)=>{pointer={clientX:event.clientX,clientY:event.clientY};};
	document.addEventListener('pointermove',recordPointer,true);
	let activeWindow:ActiveWindowInfo|undefined;
	// panel_application_drag_motion, drag_leave, drag_drop and
	// drag_data_received of panel-core.ts, in GTK's order: motion, then
	// leave right before the drop, then the data
	function dropOn(view:PanelWindowView,target:string,data:string|number,x:number,y:number):void{
		context.send('panel-drag-motion',{id:view.id,target,x,y,layout:view.itembarLayout()} as unknown as CloneValue);
		context.send('panel-drag-leave',{id:view.id});view.setDropHighlight(-1);
		context.send('panel-drag-drop',{id:view.id,target});
		context.send('panel-drag-data',{id:view.id,target,data});
	}
	// panel_application_plugin_move: gtk_drag_begin_with_coordinates has no
	// browser counterpart (a page cannot start a native drag), so the plugin
	// follows the pointer over the panels until the next button press, and
	// Escape cancels it; panel_application_plugin_move_drag_end runs either way
	let pluginMove:{cancel():void}|undefined;
	function startPluginMove(windowId:number,uniqueId:number):void{
		pluginMove?.cancel();
		const target='xfce-panel/plugin-widget';
		let over:PanelWindowView|undefined;
		const viewAt=(event:PointerEvent)=>[...panels.values()].find(view=>view.element.contains(document.elementFromPoint(event.clientX,event.clientY)));
		const leave=()=>{if(over){context.send('panel-drag-leave',{id:over.id});over.setDropHighlight(-1);over=undefined;}};
		const move=(event:PointerEvent)=>{
			const view=viewAt(event);
			if(view!==over)leave();
			over=view;
			if(view){const {x,y}=view.windowPoint(event);context.send('panel-drag-motion',{id:view.id,target,x,y,layout:view.itembarLayout()} as unknown as CloneValue);}
		};
		const press=(event:PointerEvent)=>{
			event.preventDefault();event.stopPropagation();
			const view=viewAt(event);
			if(view){const {x,y}=view.windowPoint(event);over=undefined;dropOn(view,target,uniqueId,x,y);}
			else leave();
			end();
		};
		const key=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();leave();end();}};
		const end=()=>{
			document.removeEventListener('pointermove',move,true);document.removeEventListener('pointerdown',press,true);document.removeEventListener('keydown',key,true);
			document.documentElement.style.cursor='';pluginMove=undefined;
			context.send('panel-plugin-move-end',{id:windowId});
		};
		document.addEventListener('pointermove',move,true);document.addEventListener('pointerdown',press,true);document.addEventListener('keydown',key,true);
		document.documentElement.style.cursor='move';
		pluginMove={cancel:()=>{leave();end();}};
	}
	// panel-core.ts PanelApplicationHost calls that land on a panel window
	function windowMessage(message:ProgramMessage):boolean{
		const payload=(message.payload??{}) as Record<string,unknown>;
		const view=panels.get(Number(payload.id));
		switch(message.type){
			// panel_window_freeze_autohide / thaw_autohide
			case 'panel-autohide':if(payload.freeze===true)view?.freezeAutohide();else view?.thawAutohide();return true;
			// the "active" property: the marching ants of the selected panel
			case 'panel-active':view?.model.setProperty('active',payload.active===true,'binding');return true;
			case 'panel-focus':view?.model.focus();return true;
			case 'panel-plugin-move':startPluginMove(Number(payload.id),Number(payload.plugin));return true;
			// gdk_drag_status and panel_itembar_set_drop_highlight_item
			case 'panel-drag-status':view?.setDropHighlight(typeof payload.highlight==='number'?payload.highlight:-1);return true;
			// gtk_drag_get_data already followed the drop, and gtk_drag_finish
			// has nothing to tell a local drag source
			case 'panel-drag-drop':case 'panel-drag-finish':return true;
			case 'tic-tac-toe':dialogsHost.showTicTacToe();return true;
			case 'panel-background-image':{
				// the guest file as a blob URL for -gtk-scaled (url ())
				const {uri,bytes,mime}=payload as {uri?:unknown;bytes?:unknown;mime?:unknown};
				if(typeof uri!=='string'||!(bytes instanceof Uint8Array))return true;
				const old=backgroundImages.get(uri);if(old)URL.revokeObjectURL(old);
				backgroundImages.set(uri,URL.createObjectURL(new Blob([bytes.slice()],{type:typeof mime==='string'?mime:''})));
				for(const panel of panels.values())panel.backgroundImageLoaded();
				return true;
			}
		}
		return false;
	}
	// the xfconf values each window's bindings last applied
	const boundProperties=new Map<number,{properties:Record<string,unknown>;darkMode:boolean}>();
	// the PanelWindow side of panel_application_xfconf_window_bindings and
	// the panel menu items that leave panel-window.c
	function windowCallbacks(id:number){
		return {
			themeScope:context.themeScope,
			propertyNotify(property:PanelWindowProperty,value:PanelWindowValue,origin:PropertyOrigin){
				// a value xfconf just set is not written back
				if(origin==='binding')return;
				if(property==='position'){if(typeof value==='string')context.send('position',{id,value});return;}
				const xfconf=propertyToXfconf(property,value);
				if(validatePanelProperty(property,xfconf))context.send('panel-property',{id,key:property,value:xfconf as boolean|string|number});
			},
			menuAction(action:Exclude<PanelMenuAction,'lock'>){
				if(action==='add-items')addItems(id);
				else if(action==='preferences')openPreferences(id);
				else if(action==='tic-tac-toe')dialogsHost.showTicTacToe();
				// panel_application_logout, panel_dialogs_show_about and
				// panel_utils_show_help (NULL, NULL, NULL) run in the worker
				else panelAction(action==='help'?'window-help':action==='about'?'about':'logout',id);
			},
			// /panels/dark-mode reaches gtk-application-prefer-dark-theme through
			// the worker's applyDarkMode hook
			setPreferDarkTheme(){},
			resolveImage:(uri:string)=>backgroundImages.get(uri),
			drop(type:string,value:string,x:number,y:number){
				const view=panels.get(id);if(!view)return false;
				dropOn(view,type,type==='xfce-panel/plugin-widget'?Number(value):value,x,y);return true;
			},
		};
	}
	// browser URLs of guest background-image files, read by the worker
	const backgroundImages=new Map<string,string>();
	const requestedImages=new Set<string>();
	function requestBackgroundImages(snapshot:PanelSnapshot):void{
		for(const panel of snapshot.config.panels){
			const image=panel.properties['background-image'];
			if(typeof image!=='string'||!image)continue;
			const uri=commandlineArgUri(image);
			if(requestedImages.has(uri))continue;
			requestedImages.add(uri);context.send('panel-background-image',{id:panel.id,uri});
		}
	}
	const propertyDialogs = new Map<number, {widget:PluginPropertiesView|ClockDialogView|SnDialogView; unmount:()=>void}>();
	const fileDialogs=new Map<number,{widget:GtkFileChooserDialog;unmount:()=>void}>();
	function openFileChooser(plugin:ConfiguredPlugin,key:string,initial:string,folder:boolean) {
		runFileChooser(plugin.id,folder?'Select a Directory':'Select a Menu File',folder,folder?initial:initial.slice(0,initial.lastIndexOf('/'))||'/',null,
			value=>context.send('plugin-property',{id:plugin.id,key,value}));
	}
	// a plugin's guest GtkFileChooserDialog: the worker lists each folder
	// (plugin-file-list), and an accepted filename goes to done
	function runFileChooser(id:number,title:string,folder:boolean,startFolder:string,filename:string|null,done:(filename:string)=>void) {
		if(!mountTransient)return;
		fileDialogs.get(id)?.widget.destroy();
		const widget=new GtkFileChooserDialog({title,action:folder?'select-folder':'open',visible:true});
		const unmount=mountTransient(widget);
		fileDialogs.set(id,{widget,unmount});
		widget.connect('destroy',()=>{fileDialogs.delete(id);unmount();});
		widget.connect('folder-requested',(_,path,generation)=>context.send('plugin-file-list',{id,path,generation,folder}));
		widget.connect('response',(_,response)=>{
			if(response===-3){
				const value=widget.getFilename();
				if(value)done(value);
			}
			widget.destroy();
		});
		// gtk_file_chooser_set_filename opens the file's folder; the vgtk
		// listing has no preselected row
		widget.requestFolder(filename?filename.slice(0,filename.lastIndexOf('/'))||'/':startFolder);
		widget.present();
	}

	const mountTransient = (context as ViewContext & {mountTransient?:(dialog:GtkDialog)=>()=>void}).mountTransient;
	// XfceIconChooserDialog requests of the plugin dialogs (icon-chooser.ts)
	setIconChooserTransport(request=>context.send('icon-chooser',request as unknown as CloneValue));
	// slots of the plugins that run in wrapper-2.0 (panel-plugin-external.view.ts)
	const externals=new ExternalPluginsView(context,display,mountTransient);
	// the autohide locks of the plugin dialogs, per plugin id across re-renders
	const dialogLocks=new PanelDialogAutohideLocks((id,signal)=>context.send('provider-signal',{id,signal}));
	const launcherDialogs=new LauncherDialogs((type,payload)=>context.send(type,payload as unknown as CloneValue),mountTransient,
		(id,dialog)=>panelUtilsBuilderConnectAutohide(dialogLocks.plugin(id),dialog));
	const launcherViews=new Map<number,{widget:LauncherView;panel:PanelWindowView}>();
	// Whisker Menu windows and settings dialogs outlive each render
	const whiskers=new WhiskerMenuViews({display,presentDialog:dialog=>presentTransient(dialog),
		chooseFile:(id,title,folder,filename,done)=>runFileChooser(id,title,false,folder,filename,done),mountDialog:dialog=>mountTransient?.(dialog)??(()=>{}),pointer:()=>pointer,themeScope:context.themeScope},
		(id,event,value)=>context.send('plugin-event',{id,event,value}));
	function openProperties(plugin: ConfiguredPlugin) {
		if(plugin.name==='launcher'){launcherDialogs.open(plugin);return;}
		if(plugin.name==='whiskermenu'){whiskers.get(plugin.id)?.configure();return;}
		// "configure-plugin": SettingsDialog::popup
		if(plugin.name==='docklike'){docklikes.get(plugin.id)?.widget.configure();return;}
		const existing=propertyDialogs.get(plugin.id);
		if(existing){existing.widget.present();return;}
		if(!mountTransient) {console.error('Native panel requires mountTransient for plugin properties');return;}
		const clockData=current?.data[plugin.id];
		if(plugin.name==='systray'){
			// sn_plugin_configure_plugin: the plugin's own SnDialog
			const widget=new SnDialogView(plugin,clockData?.name==='systray'?clockData.state:undefined,{
				property:(key,value)=>context.send('plugin-property',{id:plugin.id,key,value}),
				event:(event,value)=>context.send('plugin-event',{id:plugin.id,event,value}),presentTransient,themeScope:context.themeScope});
			const unmount=mountTransient(widget);
			propertyDialogs.set(plugin.id,{widget,unmount});
			widget.connect('destroy',()=>{propertyDialogs.delete(plugin.id);unmount();});
			// xfce_panel_plugin_block_autohide when the dialog is made and
			// sn_plugin_unblock_autohide on its finalize
			const lock=dialogLocks.plugin(plugin.id);lock.blockAutohide(true);widget.connect('destroy',()=>lock.blockAutohide(false));
			widget.present();return;
		}
		if(plugin.name==='clock'){
			const widget=new ClockDialogView(plugin,clockData?.name==='clock'?clockData.state:undefined,{
				change:(key,value)=>context.send('plugin-property',{id:plugin.id,key,value}),help:()=>context.send('plugin-help',{id:plugin.id}),
				send:(event,value)=>context.send('plugin-event',{id:plugin.id,event,value}),present:presentTransient});
			const unmount=mountTransient(widget);
			propertyDialogs.set(plugin.id,{widget,unmount});
			widget.connect('destroy',()=>{propertyDialogs.delete(plugin.id);unmount();});
			panelUtilsBuilderConnectAutohide(dialogLocks.plugin(plugin.id),widget);
			widget.present();return;
		}
		const widget=new PluginPropertiesView(plugin,(key,value)=>context.send('plugin-property',{id:plugin.id,key,value}),
			()=>context.send('plugin-help',{id:plugin.id}),(key,initial,folder)=>openFileChooser(plugin,key,initial,folder),presentTransient);
		const menuData=current?.data[plugin.id];
		if(menuData?.name==='pager')widget.pagerWorkspacesChanged(menuData.state.workspaces.length);
		if(plugin.name==='tasklist')widget.setTasklistMonitors(display!.monitors().map(monitor=>({connector:monitor.id})));
		if(menuData?.name==='applicationsmenu')widget.setMenuEditor(menuData.state.editorFound,()=>context.send('plugin-event',{id:plugin.id,event:'edit-menu'}));
		const unmount=mountTransient(widget);
		propertyDialogs.set(plugin.id,{widget,unmount});
		widget.connect('destroy',()=>{propertyDialogs.delete(plugin.id);unmount();});
		// panel_utils_builder_new: the dialog blocks autohide while shown
		panelUtilsBuilderConnectAutohide(dialogLocks.plugin(plugin.id),widget);
		widget.present();
	}
	// panel-preferences-dialog.c, panel-item-dialog.c and panel-tic-tac-toe.c;
	// autohideBlock is PanelApplication autohide_block for recreated views
	let autohideBlock=0;
	const dialogsHost=new PanelDialogsHost({
		send:(type,payload)=>context.send(type,payload as CloneValue),mountTransient,themeScope:context.themeScope,
		openProperties:id=>{const plugin=current?.config.panels.flatMap(p=>p.plugins).find(p=>p.id===id);if(plugin)openProperties(plugin);},
		windowsBlocked:blocked=>{autohideBlock+=blocked?1:-1;for(const view of panels.values())blocked?view.freezeAutohide():view.thawAutohide();},
		windowSelect:()=>{},
	});
	function presentTransient(dialog:GtkDialog):void{
		if(!mountTransient){dialog.destroy();return;}
		const unmount=mountTransient(dialog);dialog.connect('destroy',unmount);dialog.present();
	}
	function panelAction(event:string,id:number,value?:import('./panel-application.ts').PanelConfigValue){context.send('panel-action',{id,event,value});}
	function addItems(id:number){dialogsHost.showItems(id);}
	function openPreferences(id:number){dialogsHost.showPreferences(id);}
	// libxfce4panel XfcePanelPlugin of each rendered plugin (right-click menu, provider signals)
	const pluginProviders:{dispose():void}[]=[];
	function clear() {
		for(const provider of pluginProviders.splice(0))provider.dispose();
		for(const c of directoryDialogs.values()){c.unmount();c.widget.destroy();}directoryDialogs.clear();directories.clear();
		for(const c of confirmations.values()){c.unmount();c.widget.destroy();}confirmations.clear();
		// the panel windows outlive a snapshot, like the PanelWindow GObjects
		// their xfconf bindings update; only their itembar children are rebuilt
		for (const panel of panels.values()) {panel.itembar.clear();panel.pluginProviders.clear();}
		remotePopups.clear();
		showingDesktop.clear();
		applicationsMenus.clear();
		clocks.clear();
		externals.clear();
		pagers.clear();
		windowMenus.clear();
		docklikes.clear();
		launcherViews.clear();
		trays.clear();
		actionViews.clear();
		tasklists.clear();
	}

	function canUpdateInPlace(prev: PanelSnapshot, next: PanelSnapshot): boolean {
		if (prev.config.panels.length !== next.config.panels.length) return false;
		for (let i = 0; i < next.config.panels.length; i++) {
			const prevPanel = prev.config.panels[i];
			const nextPanel = next.config.panels[i];
			if (prevPanel.id !== nextPanel.id || !panels.has(nextPanel.id)) return false;
			if ((prev.locked?.[nextPanel.id] === true) !== (next.locked?.[nextPanel.id] === true)) return false;
			for (const key of ['mode', 'size', 'nrows', 'icon-size', 'position'] as const) {
				if (prevPanel.properties[key] !== nextPanel.properties[key]) return false;
			}
			if (prevPanel.plugins.length !== nextPanel.plugins.length) return false;
			for (let j = 0; j < nextPanel.plugins.length; j++) {
				const prevPlugin = prevPanel.plugins[j];
				const nextPlugin = nextPanel.plugins[j];
				if (prevPlugin.id !== nextPlugin.id || prevPlugin.name !== nextPlugin.name) return false;
				const prevData = prev.data[nextPlugin.id];
				const nextData = next.data[nextPlugin.id];
				if (!prevData || !nextData || prevData.name !== nextData.name) return false;
				switch (nextData.name) {
					case 'separator':
						if (!sameJson(prevPlugin.properties, nextPlugin.properties)) return false;
						break;
					case 'showdesktop':
						if (prevData.name !== 'showdesktop' || prevData.icon !== nextData.icon || !showingDesktop.has(nextPlugin.id)) return false;
						break;
					case 'applicationsmenu':
						if (prevData.name !== 'applicationsmenu' || prevData.state.small !== nextData.state.small || !applicationsMenus.has(nextPlugin.id)) return false;
						break;
					case 'tasklist':
						if (!tasklists.has(nextPlugin.id)) return false;
						break;
					case 'pager':
						if (!pagers.has(nextPlugin.id)) return false;
						break;
					case 'systray':
						if (!sameJson(prevPlugin.properties, nextPlugin.properties) || !trays.has(nextPlugin.id)) return false;
						break;
					case 'actions':
						if (!actionViews.has(nextPlugin.id)) return false;
						break;
					case 'launcher':
						if (prevData.name !== 'launcher' || prevData.state.showLabel !== nextData.state.showLabel || !sameJson(prevData.state.actions, nextData.state.actions) || !launcherViews.has(nextPlugin.id)) return false;
						break;
					case 'directorymenu':
						if (prevData.name !== 'directorymenu' || !sameJson(prevData.state, nextData.state)) return false;
						break;
					case 'whiskermenu':
						if (!sameJson(prevPlugin.properties, nextPlugin.properties) || !whiskers.get(nextPlugin.id)) return false;
						break;
					case 'windowmenu':
						if (prevData.name !== 'windowmenu' || prevData.state.style !== nextData.state.style || !windowMenus.has(nextPlugin.id)) return false;
						break;
					case 'docklike':
						if (prevData.name !== 'docklike' || !prevData.state || !nextData.state || !docklikes.has(nextPlugin.id)) return false;
						break;
					case 'clock':
						if (prevPlugin.properties['rotate-vertically'] !== nextPlugin.properties['rotate-vertically'] || !clocks.has(nextPlugin.id)) return false;
						break;
					default:
						return false;
				}
			}
		}
		return true;
	}

	function updateDialogsAndMeta(snapshot: PanelSnapshot): void {
		launcherDialogs.retain(new Set(snapshot.config.panels.flatMap(panel=>panel.plugins).filter(plugin=>plugin.name==='launcher').map(plugin=>plugin.id)));
		dialogsHost.update(snapshot.config,display!.monitors());
		requestBackgroundImages(snapshot);
		for(const [id,dialog] of propertyDialogs){
			const plugin=snapshot.config.panels.flatMap(panel=>panel.plugins).find(plugin=>plugin.id===id);
			if(plugin)dialog.widget.updateProperties(plugin.properties);else dialog.widget.destroy();
			const trayData=snapshot.data[id];
			if(plugin&&dialog.widget instanceof SnDialogView&&trayData?.name==='systray')dialog.widget.updateState(trayData.state);
			if(plugin&&dialog.widget instanceof PluginPropertiesView&&trayData?.name==='pager')dialog.widget.pagerWorkspacesChanged(trayData.state.workspaces.length);
		}
	}

	function updateInPlace(prev: PanelSnapshot, snapshot: PanelSnapshot): void {
		current = snapshot;
		updateDialogsAndMeta(snapshot);
		for (let i = 0; i < snapshot.config.panels.length; i++) {
			const panel = snapshot.config.panels[i];
			const prevPanel = prev.config.panels[i];
			const view = panels.get(panel.id);
			if (!view) continue;
			const props = panel.properties;
			const model = view.model;
			model.setLocked(snapshot.locked?.[panel.id] === true);
			const previous = boundProperties.get(panel.id);
			applyBoundProperties(model, props, previous?.properties, snapshot.config.darkMode, previous?.darkMode);
			boundProperties.set(panel.id, { properties: { ...props }, darkMode: snapshot.config.darkMode });
			let needsResize = !sameJson(prevPanel.properties, props) || prev.config.darkMode !== snapshot.config.darkMode;
			for (const plugin of panel.plugins) {
				const prevData = prev.data[plugin.id];
				const data = snapshot.data[plugin.id];
				if (!data) continue;
				if (data.name === 'launcher') launcherDialogs.state(plugin.id, data.state, plugin.properties);
				if (sameJson(prevData, data)) continue;
				if (data.name === 'showdesktop') showingDesktop.get(plugin.id)?.update(data.active, data.tooltip);
				else if (data.name === 'applicationsmenu') { applicationsMenus.get(plugin.id)?.widget.update(data.state); needsResize = true; }
				else if (data.name === 'tasklist') { tasklists.get(plugin.id)?.widget.update(data.state); needsResize = true; }
				else if (data.name === 'pager') { pagers.get(plugin.id)?.widget.update(data.state); needsResize = true; }
				else if (data.name === 'systray') { trays.get(plugin.id)?.widget.update(data.state); needsResize = true; }
				else if (data.name === 'actions') { actionViews.get(plugin.id)?.widget.update(data.state); needsResize = true; }
				else if (data.name === 'launcher') { launcherViews.get(plugin.id)?.widget.update(data.state); needsResize = true; }
				else if (data.name === 'whiskermenu') whiskers.update(plugin.id, data.state);
				else if (data.name === 'windowmenu') { windowMenus.get(plugin.id)?.widget.update(data.state); needsResize = true; }
				else if (data.name === 'docklike' && data.state) { docklikes.get(plugin.id)?.widget.update(data.state); needsResize = true; }
				else if (data.name === 'clock') clocks.get(plugin.id)?.update(data.state);
			}
			if (needsResize) view.queueResize();
		}
	}

	function render(snapshot: PanelSnapshot) {
		if (snapshot.revision !== undefined && current?.revision === snapshot.revision) return;
		if (current && canUpdateInPlace(current, snapshot)) {
			updateInPlace(current, snapshot);
			return;
		}
		clear();
		current = snapshot;
		updateDialogsAndMeta(snapshot);
		// panel windows removed from /panels
		for(const [id,view] of panels)if(!snapshot.config.panels.some(panel=>panel.id===id)){view.destroy();panels.delete(id);boundProperties.delete(id);}
		for (const [index, panel] of snapshot.config.panels.entries()) {
			const monitor = chooseMonitor(panel, display!.monitors());
			if (!monitor) continue;
			const existing = panels.get(panel.id);
			// panel_window_new (screen, id, application->autohide_block)
			const view = existing ?? new PanelWindowView(panel.id, display!, autohideBlock, windowCallbacks(panel.id));
			panels.set(panel.id, view);
			const props = panel.properties;
			const number = (key: string, fallback: number) => typeof props[key] === 'number' ? Number(props[key]) : fallback;
			const model = view.model;
			// panel_application_xfconf_window_bindings: panel_window_set_locked
			// with xfconf_channel_is_property_locked of /panels/panel-N
			model.setLocked(snapshot.locked?.[panel.id] === true);
			const previous = boundProperties.get(panel.id);
			applyBoundProperties(model, props, previous?.properties, snapshot.config.darkMode, previous?.darkMode);
			boundProperties.set(panel.id, { properties: { ...props }, darkMode: snapshot.config.darkMode });
			// panel_application_new_window: a valid position so not all panels overlap
			if (!model.hasPosition()) {
				model.setProperty('position', 'p=0;x=100;y=' + (30 + index * (48 + 10)));
				model.setProperty('size', 48);
			}
			view.itembar.model.size = model.size;
			view.itembar.model.nrows = model.nrows;
			const metrics = new PanelPluginMetrics(model.size, model.nrows, model.iconSize, model.mode);
			for (const plugin of panel.plugins) {
				const data = snapshot.data[plugin.id];
				if (!data) throw Error('Missing data for native plugin ' + plugin.id);
				const send = (event: string, value?: boolean | string | number) => context.send('plugin-event', { id: plugin.id, event, value });
				// the plugin's XfcePanelPlugin, attached below once its widget is in the itembar
				let xfcePlugin: XfcePanelPlugin | undefined;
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
					const widget = new ApplicationsMenuView({state: data.state, size: metrics.getSize(), mode: model.mode, widgetAnchor, menuAnchor},
						id => send('activate', id), active=>active?view.freezeAutohide():view.thawAutohide());
					applicationsMenus.set(plugin.id, { widget, panel: view });
					view.itembar.insert(plugin.id, widget, data.state.small ? ChildOption.Small : ChildOption.None);remotePopups.set(plugin.id,widget);
				} else if (data.name === 'tasklist') {
					const [widgetAnchor, menuAnchor] = anchors(model.snapPosition, model.horizontal);
					const widget = new TasklistView({ size: metrics.getSize(), nrows: metrics.nrows, mode: model.mode, iconSize: metrics.getIconSize(), widgetAnchor, menuAnchor, send, autohide: block => block ? view.freezeAutohide() : view.thawAutohide() });
					widget.update(data.state);
					view.itembar.insert(plugin.id, widget, ChildOption.Expand);
					tasklists.set(plugin.id, { widget, panel: view });
				} else if (data.name === 'pager') {
					const widget = new PagerView(model.mode,metrics.getSize(),send);
					widget.update(data.state);
					view.itembar.insert(plugin.id,widget,ChildOption.None);
					pagers.set(plugin.id,{widget,panel:view});
					const mouseLock = new MouseLockButtonView();
					view.itembar.insert(-10000 - plugin.id, squarePlugin(mouseLock, Math.trunc(metrics.getSize() / metrics.nrows)), ChildOption.Small);
				} else if (data.name === 'systray') {
					const [widgetAnchor, menuAnchor] = anchors(model.snapPosition, model.horizontal);
					const widget=new SnPluginView(plugin.properties,metrics.getSize(),metrics.nrows,metrics.getIconSize(),model.mode,(event,value)=>send(event,value),()=>view.queueResize(),
						{widgetAnchor,menuAnchor,freeze:()=>view.freezeAutohide(),thaw:()=>view.thawAutohide(),themeScope:context.themeScope});
					widget.update(data.state);view.itembar.insert(plugin.id,widget,ChildOption.None);trays.set(plugin.id,{widget,panel:view});
				} else if (data.name === 'actions') {
					const [a,b]=anchors(model.snapPosition,model.horizontal);
					const widget=new ActionsView(data.state,model.mode,metrics.getSize(),metrics.nrows,metrics.getIconSize(),a,b,name=>send('activate',name),block=>block?view.freezeAutohide():view.thawAutohide());
					view.itembar.insert(plugin.id,widget,ChildOption.None);
					actionViews.set(plugin.id,{widget,panel:view});
				} else if (data.name === 'launcher') {
					const [a,b]=anchors(model.snapPosition,model.horizontal);
					const widget=new LauncherView(data.state,model.mode,metrics.getSize(),metrics.nrows,metrics.getIconSize(),a,b,send);
					view.itembar.insert(plugin.id,widget,data.state.showLabel&&model.mode===2?ChildOption.None:ChildOption.Small);remotePopups.set(plugin.id,widget);
				launcherViews.set(plugin.id,{widget,panel:view});launcherDialogs.state(plugin.id,data.state,plugin.properties);
				} else if(data.name==='directorymenu'){
					const [a,b]=anchors(model.snapPosition,model.horizontal);
					const widget=new DirectoryMenuView(data.state,Math.trunc(metrics.getSize()/metrics.nrows),metrics.getIconSize(),a,b,send,block=>block?view.freezeAutohide():view.thawAutohide());
					view.itembar.insert(plugin.id,squarePlugin(widget,Math.trunc(metrics.getSize()/metrics.nrows)),ChildOption.Small);directories.set(plugin.id,widget);remotePopups.set(plugin.id,widget);
				} else if(data.name==='whiskermenu'){
					const [a,b]=anchors(model.snapPosition,model.horizontal);
					const rendered=whiskers.render(plugin.id,data.state,{mode:model.mode,size:metrics.getSize(),nrows:metrics.nrows,iconSize:metrics.getIconSize(),
						scale:monitor.scale,widgetAnchor:a,menuAnchor:b,blockAutohide:block=>block?view.freezeAutohide():view.thawAutohide()});
					view.itembar.insert(plugin.id,rendered.widget,rendered.small?ChildOption.Small:ChildOption.None);
				} else if(data.name==='windowmenu'){
					const [a,b]=anchors(model.snapPosition,model.horizontal);
					const widget=new WindowMenuView(data.state,{mode:model.mode,size:metrics.getSize(),nrows:metrics.nrows,iconSize:metrics.getIconSize(),widgetAnchor:a,menuAnchor:b,
						blockAutohide:block=>block?view.freezeAutohide():view.thawAutohide()},send);
					// xfce_panel_plugin_set_small follows BUTTON_STYLE_ICON
					view.itembar.insert(plugin.id,widget,data.state.style===0?ChildOption.Small:ChildOption.None);windowMenus.set(plugin.id,{widget,panel:view});remotePopups.set(plugin.id,widget);
				} else if (data.name === 'docklike') {
					if (!data.state) continue;
					const widget = new DocklikeView(plugin.id, data.state, {
						send: (event, args) => context.send('plugin-event', { id: plugin.id, event, value: JSON.stringify(args) }),
						mountPopup: (id, element) => display!.mountPopup(id, element, monitor.id),
						monitor: () => monitor,
						menuShown: active => active ? view.freezeAutohide() : view.thawAutohide(),
						presentDialog: presentTransient,
						mountDialog: dialog => mountTransient?.(dialog) ?? (() => {}),
						requestFolder: (path, generation) => context.send('plugin-file-list', { id: plugin.id, path, generation, folder: false }),
					});
					view.itembar.insert(plugin.id, widget, ChildOption.None);
					docklikes.set(plugin.id, { widget, panel: view });
				} else if (data.name === 'external') {
					view.itembar.insert(plugin.id, externals.insert(view, panel.id, plugin.id, data, model.mode, monitor.id), externalChildOption(data));
				} else if (data.name === 'clock') {
					const angle = model.mode === 1 && plugin.properties['rotate-vertically'] !== false ? 270 : 0;
					let mounted = false;
					const widget = new ClockView(angle, () => { if (mounted) view.queueResize(); },metrics.getSize(),model.horizontal,send,{
						popupWindow:(window,attach)=>xfcePlugin?.popupWindow(window,attach)});
					widget.update(data.state);
					view.itembar.insert(plugin.id, widget, ChildOption.None);
					mounted = true;
					clocks.set(plugin.id, widget);
				}
				// an external plugin's XfcePanelPlugin and menu live in wrapper-2.0
				const pluginWidget=plugin.name&&data.name!=='external'?view.itembar.getWidget(plugin.id):undefined;
				if (plugin.name&&pluginWidget) {
					const name=plugin.name;
					// xfce_panel_plugin_menu_insert_item: the launcher's desktop actions
					const menuItems=(data.name==='launcher'?data.state.actions??[]:[]).map(action=>{
						const item=new GtkMenuItem({label:action.name,visible:true});
						item.connect('activate',()=>context.send('plugin-event',{id:plugin.id,event:'action',value:action.id}));return item;
					});
					// Whisker Menu inserts its Edit Applications command
					const editor=data.name==='whiskermenu'?whiskers.get(plugin.id)?.menuEditorItem():undefined;
					if(editor){const item=new GtkMenuItem({label:editor.label,'use-underline':true,visible:editor.visible,sensitive:editor.sensitive});item.connect('activate',editor.activate);menuItems.push(item);}
					const attached=attachPanelPlugin({
						name,uniqueId:plugin.id,displayName:pluginTitles[name]??name,widget:pluginWidget,themeScope:context.themeScope,
						// every internal plugin calls xfce_panel_plugin_menu_show_configure;
						// panel_window_set_provider_info passes panel_window_get_locked
						showConfigure:true,locked:model.getLocked(),mode:model.mode,size:view.itembar.model.size,nrows:view.itembar.model.nrows,
						iconSize:number('icon-size',0),screenPosition:model.screenPosition(),menuItems,
						// a tasklist button's own menu prevents the default; the empty area reaches the plugin menu
						// an SnButton that shows its item menu prevents the default (sn_button_button_press)
						accept:event=>!((name==='tasklist'||name==='systray')&&event.defaultPrevented&&!event.ctrlKey),
						confirm:request=>new Promise(resolve=>dialogsHost.confirm(request.stockId,request.confirmLabel,request.secondaryText,request.primaryText,resolve)),
						configure:()=>{const latest=current?.config.panels.flatMap(p=>p.plugins).find(p=>p.id===plugin.id)??plugin;openProperties(latest);},
						// xfce_panel_plugin_popup_window: popup root on the panel's monitor,
						// the panel windows take their own presses (owner_events)
						popup:{mount:(id,element)=>display!.mountPopup(id,element,monitor.id),toplevel:()=>view.element,monitor:()=>monitor,
							ownerEvents:target=>[...panels.values()].some(panel=>panel.element.contains(target))},
						// panel_application_plugin_provider_signal cases with a hook here
						// panel_application_plugin_provider_signal runs in panel-core.ts; the
						// view keeps its itembar child options in step for expand, shrink and small
						callbacks:{
							setExpand:(_provider,on)=>{view.itembar.setChildOption(plugin.id,'expand',on);context.send('provider-signal',{id:plugin.id,signal:on?XfcePanelPluginProviderSignal.ExpandPlugin:XfcePanelPluginProviderSignal.CollapsePlugin});},
							setShrink:(_provider,on)=>{view.itembar.setChildOption(plugin.id,'shrink',on);context.send('provider-signal',{id:plugin.id,signal:on?XfcePanelPluginProviderSignal.ShrinkPlugin:XfcePanelPluginProviderSignal.UnshrinkPlugin});},
							setSmall:(_provider,on)=>{view.itembar.setChildOption(plugin.id,'small',on);context.send('provider-signal',{id:plugin.id,signal:on?XfcePanelPluginProviderSignal.SmallPlugin:XfcePanelPluginProviderSignal.UnsmallPlugin});},
							lockPanel:()=>{view.freezeAutohide();},
							unlockPanel:()=>{view.thawAutohide();},
							addNewItems:()=>{addItems(panel.id);},
							panelPreferences:()=>{openPreferences(panel.id);},
							panelLogout:()=>{panelAction('logout',panel.id);},
							panelAbout:()=>{panelAction('about',panel.id);},
							panelHelp:()=>{panelAction('window-help',panel.id);},
							unhandled:(_provider,signal)=>context.send('provider-signal',{id:plugin.id,signal}),
						},
					});
					// Docklike's Plugin::init: xfce_panel_plugin_menu_show_about and "about"
					if(name==='docklike'){attached.plugin.menuShowAbout();attached.plugin.connect('about',()=>docklikes.get(plugin.id)?.widget.about());}
					// Plugin::Plugin: xfce_panel_plugin_menu_show_about and "about"
					if(name==='whiskermenu'){attached.plugin.menuShowAbout();attached.plugin.connect('about',()=>whiskers.get(plugin.id)?.showAbout());}
					xfcePlugin=attached.plugin;
					view.pluginProviders.set(plugin.id,attached.plugin);
					pluginProviders.push(attached);
				}
			}
			view.queueResize();view.setActiveWindow(activeWindow??null);
		}
		whiskers.prune(snapshot.config.panels.flatMap(panel=>panel.plugins).filter(plugin=>plugin.name==='whiskermenu').map(plugin=>plugin.id));
	}

	// each PanelWindowView follows monitors-changed itself
	const unsubscribe = () => {};
	// panel-core.ts dialogs: about, choose panel, plugin load failure, confirm, error
	const coreDialogs = createCoreDialogs({send:(type,payload)=>context.send(type,payload as CloneValue),present:presentTransient});
	context.send('ready');
	return {
		receive(message: ProgramMessage) {
			if(coreDialogs.receive(message))return;
			if(externals.receive(message))return;
			if(message.type==='open-preferences'||message.type==='open-items'){
				const {id}=message.payload as unknown as {id:number};
				if(message.type==='open-preferences')openPreferences(id);else addItems(id);
			}
			if(message.type==='whiskermenu'){
				const {id,message:whisker}=message.payload as unknown as {id:number;message:WhiskerMessage};
				whiskers.receive(id,whisker);
			}
			if(message.type==='remote-popup'){
				const {id,atPointer}=message.payload as unknown as {id:number;atPointer:boolean};
				remotePopups.get(id)?.remotePopup(atPointer?pointer:undefined);
			}
			if(windowMessage(message))return;
			if(message.type==='active-window'){activeWindow=(message.payload as unknown as ActiveWindowInfo|null)??undefined;for(const panel of panels.values())panel.setActiveWindow(activeWindow??null);}
			if (message.type === 'snapshot') render(message.payload as unknown as PanelSnapshot);
			if (message.type === 'plugin-state') {
				const payload = message.payload as unknown as { id: number; data: PanelPluginData };
				if (current) current.data[payload.id] = payload.data;
				if(payload.data.name==='launcher'){
					const launcher=launcherViews.get(payload.id);
					launcher?.widget.update(payload.data.state);launcher?.panel.queueResize();
					launcherDialogs.state(payload.id,payload.data.state);
				}
				if (payload.data.name === 'showdesktop') showingDesktop.get(payload.id)?.update(payload.data.active, payload.data.tooltip);
				if (payload.data.name === 'applicationsmenu') {
					const menu = applicationsMenus.get(payload.id);
					menu?.widget.update(payload.data.state);
					menu?.panel.queueResize();
				}
				if (payload.data.name === 'pager') {
					const pager = pagers.get(payload.id);
					if (pager?.widget.update(payload.data.state)) pager.panel.queueResize();
				}
				if(payload.data.name==='actions'){
					const action=actionViews.get(payload.id);
					action?.widget.update(payload.data.state);
					action?.panel.queueResize();
				}
				if(payload.data.name==='whiskermenu'){whiskers.update(payload.id,payload.data.state);}
				if(payload.data.name==='windowmenu'){const menu=windowMenus.get(payload.id);if(menu?.widget.update(payload.data.state))menu.panel.queueResize();}
				if(payload.data.name==='docklike'&&payload.data.state){const dock=docklikes.get(payload.id);if(dock?.widget.update(payload.data.state))dock.panel.queueResize();}
				if(payload.data.name==='systray'){
					const tray=trays.get(payload.id);if(tray?.widget.update(payload.data.state))tray.panel.queueResize();
					const dialog=propertyDialogs.get(payload.id)?.widget;if(dialog instanceof SnDialogView)dialog.updateState(payload.data.state);
				}
				if (payload.data.name === 'clock') clocks.get(payload.id)?.update(payload.data.state);
				if (payload.data.name === 'tasklist') {
					const tasklist = tasklists.get(payload.id);
					tasklist?.widget.update(payload.data.state);
					tasklist?.panel.queueResize();
				}
			}
			if(message.type==='preferences-select')dialogsHost.newWindowCreated((message.payload as unknown as {id:number}).id);
			if(message.type==='dialog-data')dialogsHost.receiveData(message.payload as unknown as PanelDialogData);
			if(message.type==='panel-profiles')dialogsHost.receiveProfiles(message.payload as unknown as PanelProfilesPayload);
			if(message.type==='panel-file-list'){
				const {path,generation,entries}=message.payload as unknown as {path:string;generation:number;entries:import('../../vgtk/platform/choosers.ts').GuestFileEntry[]};
				dialogsHost.fileList(path,entries,generation);
			}
			if(message.type==='icon-chooser')receiveIconChooserMessage(message.payload);
			if(message.type==='plugin-file-list'){
				const {id,path,generation,entries}=message.payload as unknown as {id:number;path:string;generation:number;entries:import('../../vgtk/platform/choosers.ts').GuestFileEntry[]};
				fileDialogs.get(id)?.widget.setDirectory(path,entries,generation);
				docklikes.get(id)?.widget.setFileList(path,entries,generation);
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
			// Docklike remote events "settings" and "about" (Plugin::remoteEvent)
			if(message.type==='docklike-dialog'){
				const {id,dialog}=message.payload as unknown as {id:number;dialog:string};
				const dock=docklikes.get(id)?.widget;if(dialog==='about')dock?.about();else dock?.configure();
			}
			if(message.type.startsWith('launcher-'))launcherDialogs.receive(message.type,message.payload as unknown as Record<string,unknown>);
			// xfce_dialog_show_error from a plugin (libxfce4ui xfce-dialogs.c)
			if(message.type==='clock'){
				const {id,message:answer}=message.payload as unknown as {id:number;message:ClockMessage};
				const dialog=propertyDialogs.get(id)?.widget;if(dialog instanceof ClockDialogView)dialog.receive(answer);
			}
			if(message.type==='plugin-error'){
				const {primary,secondary}=message.payload as unknown as {primary:string;secondary:string};
				const dialog=new GtkMessageDialog({title:'Error','message-type':'error',buttons:'close',text:primary,'secondary-text':secondary,visible:true});
				dialog.connect('response',()=>dialog.destroy());presentTransient(dialog);
			}
		},
		dispose() { whiskers.destroy();coreDialogs.dispose();externals.dispose();document.removeEventListener('pointermove',recordPointer,true);pluginMove?.cancel();launcherDialogs.destroy();unsubscribe(); clear();for(const view of panels.values())view.destroy();panels.clear();boundProperties.clear();dialogsHost.dispose(); for(const dialog of fileDialogs.values())dialog.widget.destroy();fileDialogs.clear();for(const dialog of propertyDialogs.values())dialog.widget.destroy();propertyDialogs.clear(); },
	};
}
