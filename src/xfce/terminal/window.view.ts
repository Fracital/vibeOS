// xfce4-terminal 1.2.0 (bcc92696) terminal/terminal-window.c, page realm:
// TerminalWindow, its notebook of TerminalScreens, menubar, toolbar,
// popup menus, accelerators and dialogs. The action table, accelerator
// parsing, closed-tab stack and index math are in window.ts.
// Copyright (c) 2004-2008 os-cillation e.K. Written by Benedikt Meurer.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// One TerminalWindow is one keyed view (ViewProgram) of the port. All views
// of a port instance share this page realm, so TerminalViewShared keeps the
// screens by id and a tab moves between windows as the same object
// (gtk_notebook_detach_tab + terminal_window_add), followed by screen-moved.
//
// Also here, because they run on the page: the view half of
// terminal_app_open_window (window-scrollbar, window-current-page,
// window-show), terminal_app_new_window_with_terminal (window-adopt-screen),
// terminal_app_unset_urgent_bell, and terminal_app_update_accels
// (gtk-menu-bar-accel follows shortcuts-no-menukey).
//
// Skipped:
// - terminal_window_finalize: signal disconnects and unrefs; destroy()
//   releases the same resources.
// - terminal_window_style_set: no GTK style-set in vgtk; its size push/pop
//   runs on vgtk:theme-changed instead.
// - terminal_window_get_workspace: _NET_WM_DESKTOP of an X window; the
//   browser WM has none, so restart commands have no --workspace (-1).
// - terminal_window_get_preferences / get_preferences_dialog and the other
//   one-line getters are fields of the class.
// - the RGBA visual and app_paintable of terminal_window_init: the DOM is
//   always composited.
import type {CloneValue,ProgramMessage,ViewContext,ViewProgram} from '../../vgtk/shell';
import {GtkWindow,GtkDialog} from '../../vgtk/widgets/window';
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkMenu,GtkMenuItem,GtkImageMenuItem,GtkCheckMenuItem,GtkRadioMenuItem,GtkSeparatorMenuItem} from '../../vgtk/widgets/menu';
import {GtkMenuBar} from '../../vgtk/widgets/menuBar';
import {gtkColorChooserDialogNew,gdkRgbaToString} from '../../vgtk/widgets/colorChooser';
import {GtkToolbar,GtkToolButton,GtkToolItem,GtkPopover} from '../../vgtk/widgets/misc';
import {GtkNotebook,notebookTabDragPage,notebookTabDragSource,type NotebookTabPos} from '../../vgtk/widgets/notebook';
import {GtkSeparator} from '../../vgtk/widgets/separator';
import {GtkImage} from '../../vgtk/widgets/image';
import {GtkLabel} from '../../vgtk/widgets/label';
import {GtkEntry} from '../../vgtk/widgets/entry';
import {GtkButton} from '../../vgtk/widgets/button';
import {GtkCheckButton} from '../../vgtk/widgets/checkButton';
import {GtkFileChooserDialog} from '../../vgtk/widgets/chooser';
import type {GtkWidget} from '../../vgtk/widgets/widget';
import type {FontFamily,GuestFileEntry} from '../../vgtk/platform/choosers';
import {dragDestSet,type LocalDrop} from '../../vgtk/widgets/drag';
import type {WindowId,ScreenId,WindowOpen,ScreenOpen,WorkerToView,ViewToWorker,TabRestore} from './protocol.ts';
import {
	actionEntries,getActionEntry,AccelMap,accelMapAddEntries,matchingEntries,tabAccelPath,
	acceleratorLabel,acceleratorName,accelMatches,mnemonicModifier,eventModifiers,
	ClosedTabs,closedTabAttr,confirmClose,confirmResponse,CONFIRMED_CLOSE_TAB,CONFIRMED_CLOSE_WINDOW,type ConfirmResult,
	canGoLeft,canGoRight,switchTabTarget,moveTabTarget,showTabs,newTabPosition,workingDirectory,visibilityValue,
	dropPosition,notebookScroll,scrollDirection,scrollZoom,zoomIn,zoomOut,zoomReset,ZOOM_LEVEL_DEFAULT,VISIBILITY_DEFAULT,
	fileMenu,editMenu,viewMenu,terminalMenu,tabsMenu,helpMenu,contextMenu,toolbarItems,menubarMenus,restartCommand,
	type ActionName,type MenuNode,type WindowMenuState,type KeyEventLike,
} from './window.ts';
import {runDialog,terminalUtilActivateWindow,terminalUtilShowAboutDialog,xfceDialogShowError,xfceDialogShowHelp} from './util.view.ts';
import type {TerminalWidget,TerminalWidgetActionEntry} from './widget.view.ts';
import {actionEntries as widgetActionEntries} from './widget.view.ts';
import {TerminalScreen,TerminalViewHost,type TerminalScreenWindow,type TerminalAccelGroup} from './screen.view.ts';
import {terminalSearchDialogNew,type TerminalSearchDialog} from './search-dialog.view.ts';
import {terminalPreferencesDialogNew,terminalPreferencesViewFor,terminalShortcutsAccelMap,type TerminalPreferencesDialog,type TerminalPreferencesDialogHost} from './preferences-dialog.view.ts';
import {gGetCharset} from './encoding-action.view.ts';
import {defaultPreference,preferenceNames,type PreferenceName} from './preferences.ts';

// terminal-encoding-action.c (encoding-action.view.ts TerminalEncodingAction)
export interface EncodingAction {
	connect(signal:'encoding-changed',handler:(action:unknown,charset:string|null)=>unknown):number;
	setCharset(charset:string|null):void;              // [terminal_encoding_action_set_charset]
	createMenuItem():GtkMenuItem;                      // [gtk_action_create_menu_item]
}
export const TERMINAL_RESPONSE_SEARCH_NEXT=0,TERMINAL_RESPONSE_SEARCH_PREV=1;
// Modules joined by terminal.view.ts: window-dropdown.view.ts extends
// TerminalWindow, so it cannot be imported here
export interface TerminalWindowDeps {
	createEncodingAction?(name:string,label:string,defaultCharset:string):EncodingAction;
	// terminal_window_dropdown_new (window-dropdown.view.ts) for WindowOpen.dropDown
	createDropdownWindow?(ctx:ViewContext,shared:TerminalViewShared,deps:TerminalWindowDeps,open:WindowOpen):TerminalWindow;
}

// window requests use their own number range: TerminalViewHost numbers
// open-uri from 1 on the same 'reply' channel
const WINDOW_REQUEST_BASE=0x40000000;

// Page state shared by every window view of one port instance: the
// screens by id, one TerminalViewHost (preferences, clipboard, open-uri)
// whose sends go to the live view that owns the screen, and the accel map.
export class TerminalViewShared {
	readonly windows=new Map<WindowId,TerminalWindow>();
	readonly screens=new Map<ScreenId,TerminalScreen>();
	// the window each screen was last added to, for screen-moved
	readonly owners=new Map<ScreenId,WindowId>();
	readonly accelMap=new AccelMap();
	readonly host:TerminalViewHost;
	private readonly views=new Set<ViewContext>();
	private readonly lastValues=new Map<string,CloneValue>();
	private readonly replies=new Map<number,{resolve:(value:CloneValue)=>void;reject:(error:Error)=>void}>();
	private nextRequest=WINDOW_REQUEST_BASE;
	private readonly dialogHosts=new WeakMap<ViewContext,TerminalPreferencesDialogHost>();
	// the guest environment from the last window-open (one process)
	env:Record<string,string>={};
	private defaultsSent=false;
	hostName='localhost';
	// xsettings /Gtk/MonospaceFontName from the worker (WindowOpen and
	// 'system-monospace-font'), for font-use-system
	systemMonospaceFont:string|null=null;
	constructor(id:string){
		accelMapAddEntries(this.accelMap);
		// terminal-widget.c entries join the same accel map
		accelMapAddEntries(this.accelMap,widgetActionEntries.map(e=>({name:e.accelPath,accelPath:e.accelPath,defaultAccelerator:e.defaultAccelerator,
			type:'menu-item',label:e.menuItemLabelText,tooltip:null,icon:null,callback:'widget'})));
		// terminal_app_accel_map_changed -> terminal_app_update_windows_accels
		this.accelMap.connect(()=>{for(const w of this.windows.values())w.updateGotoAccels();});
		const shared=this;
		const router:ViewContext={
			id,root:document.createElement('div'),
			send(type,payload){shared.viewFor((payload as {screenId?:number}|undefined)?.screenId)?.send(type,payload);},
			get clipboard(){return shared.viewFor()?.clipboard;},
			mountTransient(dialog){
				const ctx=shared.viewFor();
				if(!ctx?.mountTransient)throw Error('Native terminal dialog requires ViewContext.mountTransient');
				return ctx.mountTransient(dialog);
			},
			requestClose(){},
		};
		this.host=new TerminalViewHost(router,{
			hostName:()=>this.hostName,
			systemMonospaceFont:()=>this.systemMonospaceFont,
			// g_get_charset of the guest environment the process got
			defaultCharset:()=>gGetCharset(this.env).charset,
			// the background image loader's g_file_get_contents
			readFile:async path=>{
				const ctx=this.viewFor();
				if(!ctx)throw Error('Terminal view closed');
				return (await this.request(ctx,'read-file',{path})) as unknown as Uint8Array;
			},
		});
	}
	// GtkImage icon names of every window and dialog of this process:
	// gtk_icon_theme_lookup_icon runs in the worker (the guest icon theme),
	// so an image the view builds by icon name gets its file from there.
	// Without it the toolbar, the tab close buttons and the dialog buttons
	// and icons the wasm terminal shows were empty.
	private readonly iconUrls=new Map<string,{url:string;symbolic:boolean}|null>();
	private iconObserver?:MutationObserver;
	private iconScan=0;
	private watchIcons(ctx:ViewContext):void{
		if(this.iconObserver)return;
		this.iconObserver=new MutationObserver(()=>{if(!this.iconScan)this.iconScan=requestAnimationFrame(()=>{this.iconScan=0;void this.fillIcons();});});
		this.iconObserver.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-icon-name']});
		void this.fillIcons(ctx);
	}
	// the process's theme scope class (vgtk-process-N) marks its windows and
	// its transient dialogs alike
	private iconImages():HTMLImageElement[]{
		const scopes=new Set<string>();
		for(const ctx of this.views)if(ctx.themeScope)scopes.add(ctx.themeScope);
		for(const w of this.windows.values()){
			const scoped=w.gtkWindow.element.closest('[class*="vgtk-process-"]');
			const name=scoped&&[...scoped.classList].find(c=>c.startsWith('vgtk-process-'));
			if(name)scopes.add(name);
		}
		return [...document.querySelectorAll<HTMLImageElement>('img.g-image[data-icon-name]')].filter(img=>img.dataset.iconName&&!img.getAttribute('src')&&(
			[...this.windows.values()].some(w=>w.gtkWindow.element.contains(img))||[...scopes].some(scope=>img.closest('.'+scope)!==null)));
	}
	private async fillIcons(viewCtx?:ViewContext):Promise<void>{
		const scale=Math.min(2,Math.max(1,Math.round(globalThis.devicePixelRatio||1)));
		const images=this.iconImages(),bySize=new Map<number,Set<string>>();
		const key=(name:string,size:number)=>name+'@'+size+'x'+scale;
		const size=(img:HTMLImageElement)=>parseInt(img.style.width)||16;
		for(const img of images){
			const name=img.dataset.iconName!,s=size(img);
			if(this.iconUrls.has(key(name,s)))continue;
			let names=bySize.get(s);if(!names)bySize.set(s,names=new Set());names.add(name);
		}
		const ctx=viewCtx??this.viewFor();
		if(ctx)await Promise.all([...bySize].map(async([s,names])=>{
			for(const name of names)this.iconUrls.set(key(name,s),null);
			try{
				const found=(await this.request(ctx,'icon-lookup',{names:[...names],size:s,scale})) as unknown as [string,string,boolean][];
				for(const [name,url,symbolic] of found)this.iconUrls.set(key(name,s),{url,symbolic});
			}catch{for(const name of names)this.iconUrls.delete(key(name,s));}
		}));
		for(const img of this.iconImages()){
			const icon=this.iconUrls.get(key(img.dataset.iconName!,size(img)));
			if(icon)img.src=icon.url;
		}
	}
	addView(ctx:ViewContext):void{this.views.add(ctx);this.watchIcons(ctx);}
	removeView(ctx:ViewContext):void{
		this.views.delete(ctx);
		if(!this.views.size){this.iconObserver?.disconnect();this.iconObserver=undefined;if(this.iconScan)cancelAnimationFrame(this.iconScan);this.iconScan=0;}
	}
	get viewCount():number{return this.views.size;}
	// the view of the window that holds the screen, else the focused
	// window, else any live view
	viewFor(screenId?:number):ViewContext|undefined{
		if(screenId!==undefined)for(const w of this.windows.values())if(w.pages().some(p=>p.screenId===screenId))return w.ctx;
		for(const w of this.windows.values())if(w.gtkWindow.element.contains(document.activeElement))return w.ctx;
		return this.windows.values().next().value?.ctx??this.views.values().next().value;
	}
	// TerminalPreferencesDialogHost / TerminalSearchDialogHost of one view.
	// The dialogs' TerminalPreferencesView follows host.preferences, so the
	// screens, the windows and the dialogs read one store.
	dialogHost(ctx:ViewContext,env:Readonly<Record<string,string>>):TerminalPreferencesDialogHost{
		let host=this.dialogHosts.get(ctx);
		if(host)return host;
		const help={
			read:async()=>(await this.request(ctx,'help-auto-online',{}))===true,
			write:async(active:boolean)=>{await this.request(ctx,'help-auto-online',{autoOnline:active});},
		};
		// xfce_shortcuts_editor_new (7, "Window" entries, "Terminal" entries)
		// and an XfceShortcutsAccelMap over this view's GtkAccelMap; a change
		// sends 'accel-changed' so the worker saves accels.scm. The editor
		// reads the current accelerator from accelMap.lookupEntry.
		const shortcutPaths=[...actionEntries.map(e=>e.accelPath),...widgetActionEntries.map(e=>e.accelPath)].filter((p):p is string=>!!p);
		host={
			mountTransient:ctx.mountTransient,helpAutoOnline:help,
			preferences:terminalPreferencesViewFor(this.host.preferences),
			env,defaultCharset:gGetCharset(env).charset,
			readFile:async path=>(await this.request(ctx,'read-file',{path})) as unknown as Uint8Array,
			listDirectory:async path=>(await this.request(ctx,'list-directory',{path})) as unknown as GuestFileEntry[],
			listFonts:async()=>(await this.request(ctx,'list-fonts',{})) as unknown as FontFamily[],
			openUri:uri=>this.host.openUri(uri),
			shortcuts:{
				sections:[
					{name:'Window',entries:actionEntries.filter(e=>e.accelPath).map(e=>({path:e.accelPath,label:e.label,defaultAccel:e.defaultAccelerator,hasCallback:!!e.callback}))},
					{name:'Terminal',entries:widgetActionEntries.map(e=>({path:e.accelPath,label:e.menuItemLabelText,defaultAccel:e.defaultAccelerator,hasCallback:true}))},
				],
				accelMap:terminalShortcutsAccelMap(this.accelMap,shortcutPaths,(path,accelStr)=>ctx.send('accel-changed',{path,accel:accelStr} satisfies ViewToWorker['accel-changed'])),
				keyboardGrab:ctx.keyboardGrab,
			},
		};
		this.dialogHosts.set(ctx,host);
		return host;
	}
	pref(name:string):unknown{
		const value=this.host.preferences.get(name);
		return value!==undefined?value:preferenceNames.includes(name as PreferenceName)?defaultPreference(name as PreferenceName):undefined;
	}
	// every window gets 'preferences' and 'preference-changed'; the one host
	// notifies once per change
	receivePreferences(message:ProgramMessage):void{
		if(message.type==='preferences'){
			const values=(message.payload as WorkerToView['preferences']).values,changed:Record<string,CloneValue>={};
			for(const [name,value] of Object.entries(values))if(!this.lastValues.has(name)||!Object.is(this.lastValues.get(name),value)){this.lastValues.set(name,value);changed[name]=value;}
			if(Object.keys(changed).length)this.host.receive({type:'preferences',payload:{values:changed}});
		}else{
			const p=message.payload as WorkerToView['preference-changed'];
			if(this.lastValues.has(p.name)&&Object.is(this.lastValues.get(p.name),p.value))return;
			this.lastValues.set(p.name,p.value);
			this.host.receive(message);
		}
	}
	// xfce_gtk_accel_map_add_entries reaches the worker's GtkAccelMap
	sendAccelDefaults(ctx:ViewContext):void{
		if(this.defaultsSent)return;
		this.defaultsSent=true;
		const entries:Record<string,string>={};
		for(const e of actionEntries)if(e.accelPath)entries[e.accelPath]=e.defaultAccelerator;
		for(const e of widgetActionEntries)if(e.accelPath)entries[e.accelPath]=e.defaultAccelerator;
		ctx.send('accel-defaults',{entries} satisfies ViewToWorker['accel-defaults']);
	}
	request<K extends 'list-directory'|'save-contents'|'read-file'|'help-auto-online'|'query-info'|'make-directory'|'list-fonts'|'open-folder'|'icon-lookup'>(ctx:ViewContext,type:K,payload:Omit<ViewToWorker[K],'request'>):Promise<CloneValue>{
		const request=++this.nextRequest;
		return new Promise((resolve,reject)=>{
			this.replies.set(request,{resolve,reject});
			ctx.send(type,{...payload,request} as unknown as CloneValue);
		});
	}
	reply(message:ProgramMessage):void{
		if(this.host.receive(message))return;
		const payload=message.payload as WorkerToView['reply'];
		const pending=this.replies.get(payload.request);if(!pending)return;
		this.replies.delete(payload.request);
		if(payload.error!==undefined)pending.reject(Error(payload.error));else pending.resolve(payload.value);
	}
	dispose():void{
		this.host.dispose();
		for(const r of this.replies.values())r.reject(Error('Terminal view closed'));
		this.replies.clear();
	}
}

const NOTEBOOK_NAME='xfce4-terminal-notebook';
// Homogeneous shrinking tabs for top/bottom tab strips so opening many tabs
// shrinks and ellipsizes titles instead of overflowing or showing a scrollbar.
const CSS_TABS=
	'.'+NOTEBOOK_NAME+' > .g-header.top, .'+NOTEBOOK_NAME+' > .g-header.bottom { min-width: 0; overflow: hidden; }\n'+
	'.'+NOTEBOOK_NAME+' > .g-header.top > .g-tabs, .'+NOTEBOOK_NAME+' > .g-header.bottom > .g-tabs { min-width: 0; overflow: hidden; }\n'+
	'.'+NOTEBOOK_NAME+' > .g-header.top > .g-tabs > .g-tab, .'+NOTEBOOK_NAME+' > .g-header.bottom > .g-tabs > .g-tab { flex: 1 1 0; min-width: 0; overflow: hidden; box-sizing: border-box; }\n'+
	'.'+NOTEBOOK_NAME+' > .g-header.top > .g-tabs > .g-tab > .g-box, .'+NOTEBOOK_NAME+' > .g-header.bottom > .g-tabs > .g-tab > .g-box { flex: 1 1 0; min-width: 0; overflow: hidden; }\n'+
	'.'+NOTEBOOK_NAME+' > .g-header.top > .g-tabs > .g-tab .g-label, .'+NOTEBOOK_NAME+' > .g-header.bottom > .g-tabs > .g-tab .g-label { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n'+
	'.'+NOTEBOOK_NAME+' > .g-header.top > .g-tabs > .g-tab .g-button, .'+NOTEBOOK_NAME+' > .g-header.bottom > .g-tabs > .g-tab .g-button { flex: 0 0 auto; }\n';
// CSS_SLIM_TABS with the vgtk CSS node classes for tab and button
const CSS_SLIM_TABS='.'+NOTEBOOK_NAME+' .g-tab {min-height: 0; font-weight: normal; padding: 1px; margin: 0;}\n'+
	'.'+NOTEBOOK_NAME+' .g-tab .g-button {min-height: 0; min-width: 0; padding: 1px; margin: 0;}\n'+
	'.'+NOTEBOOK_NAME+' .g-button {min-height: 0; min-width: 0; padding: 1px;}\n';
// GtkPositionType, the misc-tab-position enum order
const tabPositions:readonly NotebookTabPos[]=['left','right','top','bottom'];
const tabPosition=(value:unknown):NotebookTabPos=>tabPositions[Number(value)]??'top';
type Send=<K extends keyof ViewToWorker>(type:K,payload:ViewToWorker[K])=>void;

export class TerminalWindow implements TerminalScreenWindow {
	readonly gtkWindow:GtkWindow;
	readonly menubar:GtkMenuBar;
	readonly toolbar:GtkToolbar;
	readonly vbox:GtkBox;
	readonly notebook:GtkNotebook;
	readonly send:Send;
	fullscreenSupported=true;
	isFullscreen=false;
	// TerminalWindowPrivate
	private tabsMenu:GtkMenu|null=null;
	private nChildWindows=0;
	private gotoAccels:{path:string;index:number}[]=[];
	private preferencesDialog:TerminalPreferencesDialog|null=null;
	private searchDialog:TerminalSearchDialog|null=null;
	private releaseSearch?:()=>void;
	private titlePopover:GtkPopover|null=null;
	private gridWidth=80;
	private gridHeight=24;
	private readonly encodingAction:EncodingAction|null;
	private active:TerminalScreen|null=null;
	private lastActive:TerminalScreen|null=null;
	private readonly closedTabs=new ClosedTabs();
	private font:string|null=null;
	private scrollbarVisibility=VISIBILITY_DEFAULT;
	private zoom=ZOOM_LEVEL_DEFAULT;
	protected dropDown=false;
	urgencyHint=false;
	locale:string|null=null;
	private readonly menubarMenus:{item:GtkMenuItem;menu:GtkMenu;name:ActionName}[]=[];
	env:Record<string,string>={};
	private readonly screenSignals=new Map<TerminalScreen,number[]>();
	private widgetAccels:{entries:readonly TerminalWidgetActionEntry[];widget:TerminalWidget}|null=null;
	// terminal_screen_widget_append_accels target (the window's accel group)
	private readonly accelGroup:TerminalAccelGroup={connectActionEntries:(entries,widget)=>{this.widgetAccels={entries,widget};}};
	private readonly handledKeys=new WeakSet<object>();
	private readonly releasers:(()=>void)[]=[];
	private readonly listeners=new AbortController();
	private destroyed=false;

	constructor(readonly ctx:ViewContext,readonly shared:TerminalViewShared,readonly deps:TerminalWindowDeps,open:WindowOpen){
		this.windowId=open.windowId;
		this.send=(type,payload)=>ctx.send(type,payload as unknown as CloneValue);
		this.locale=open.locale??null;
		if(open.hostName)shared.hostName=open.hostName;
		if(open.systemMonospaceFont!==undefined)shared.systemMonospaceFont=open.systemMonospaceFont;
		// terminal_window_init
		this.gtkWindow=new GtkWindow({title:'',visible:true,decorated:true,role:open.role??'',...(open.dropDown?{}:{'default-width':658,'default-height':430})});
		// gtk_drag_dest_set: tabs dropped on the menubar, toolbar and tab strip
		this.releasers.push(dragDestSet(this.gtkWindow,['GTK_NOTEBOOK_TAB'],drop=>this.notebookDragDataReceived(null,drop)));
		this.menubar=new GtkMenuBar({visible:true});
		for(const name of menubarMenus)this.createMenu(name);
		// gtk_toolbar_new: GTK 3 DEFAULT_TOOLBAR_STYLE is BOTH_HORIZ
		this.toolbar=new GtkToolbar({visible:true,'toolbar-style':'both-horiz','icon-size':'large-toolbar'});
		this.createToolbar();
		this.vbox=new GtkBox({orientation:'vertical',visible:true,hexpand:true,vexpand:true});
		this.gtkWindow.add(this.vbox);
		// avoid transparent widgets, such as menubar or tabbar
		this.vbox.addCssClass('background');
		this.notebook=new GtkNotebook({visible:true,scrollable:true,'show-border':false,'show-tabs':this.bool('misc-always-show-tabs'),
			hexpand:true,vexpand:true,name:NOTEBOOK_NAME});
		this.notebook.addCssClass(NOTEBOOK_NAME);
		// set the notebook group id
		this.notebook.setGroupName('xfce4-terminal');
		this.installTabStyles();
		this.updateSlimTabs();
		this.notebook.connect('switch-page',(_n,page:TerminalScreen)=>this.notebookPageSwitched(page));
		this.notebook.connect('page-removed',(_n,child:TerminalScreen)=>this.notebookPageRemoved(child));
		this.notebook.connect('page-added',(_n,child:TerminalScreen)=>this.notebookPageAdded(child));
		this.notebook.connect('create-window',(_n,child:TerminalScreen,x:number,y:number)=>this.notebookCreateWindow(child,x,y));
		this.notebook.connect('page-reordered',()=>{if(this.tabsMenu)this.updateTabsMenu(this.tabsMenu);});
		const signal=this.listeners.signal,nb=this.notebook.element;
		nb.addEventListener('pointerdown',e=>{if(this.notebookButtonPressEvent(e,1)){e.preventDefault();e.stopPropagation();}},{capture:true,signal});
		nb.addEventListener('mousedown',e=>{if(e.button===1&&this.tabAt(e.clientX,e.clientY)){e.preventDefault();e.stopPropagation();}},{capture:true,signal});
		nb.addEventListener('auxclick',e=>{if(e.button===1&&this.notebookAuxClickEvent(e)){e.preventDefault();e.stopPropagation();}},{capture:true,signal});
		nb.addEventListener('dblclick',e=>{if(this.notebookButtonPressEvent(e,2)){e.preventDefault();e.stopPropagation();}},{capture:true,signal});
		nb.addEventListener('contextmenu',e=>{if(this.tabAt(e.clientX,e.clientY))e.preventDefault();},{signal});
		nb.addEventListener('pointerup',()=>this.notebookButtonReleaseEvent(),{signal});
		nb.addEventListener('wheel',e=>this.notebookScrollEvent(e),{signal,passive:false});
		this.vbox.packStart(this.menubar,false,false);
		this.vbox.packStart(this.toolbar,false,false);
		this.vbox.packStart(this.notebook,true,true);
		this.vbox.showAll();
		this.env=open.env??{};
		if(open.env)shared.env=open.env;
		this.encodingAction=deps.createEncodingAction?.('set-encoding','Set _Encoding',gGetCharset(this.env).charset)??null;
		this.encodingAction?.connect('encoding-changed',(_a,charset)=>this.actionSetEncoding(charset));
		this.updateMnemonicModifier();
		this.releasers.push(shared.host.preferences.connect(name=>{
			if(name==='misc-always-show-tabs')this.notebookShowTabs();
			else if(name==='misc-slim-tabs')this.updateSlimTabs();
			else if(name==='shortcuts-no-mnemonics')this.updateMnemonicModifier();
			// the terminal_window_new binding; a drop-down keeps its bottom tabs
			else if(name==='misc-tab-position'&&!this.dropDown)this.notebook.setTabPos(tabPosition(this.pref(name)));
		}));
		// fullscreen_supported stays TRUE: the _NET_WM_STATE_FULLSCREEN check
		// runs only on an X11 screen, and the wasm build is Broadway
		this.fullscreenSupported=true;
		const element=this.gtkWindow.element;
		element.addEventListener('keydown',e=>this.keyPressEvent(e),{capture:true,signal});
		element.addEventListener('keyup',()=>this.unsetUrgentBell(),{signal});
		// the menubar items are this window's mnemonic labels: Alt shows
		// their underlines through the bar's window key adapter
		element.addEventListener('keydown',e=>this.menubar.windowKeyEvent(e),{capture:true,signal});
		element.addEventListener('keyup',e=>this.menubar.windowKeyEvent(e),{capture:true,signal});
		element.addEventListener('focusout',e=>{if(!element.contains(e.relatedTarget as Node|null))this.menubar.windowKeyEvent({type:'focusout',key:''});},{signal});
		element.addEventListener('focusin',e=>{if(!element.contains(e.relatedTarget as Node|null))this.focusInEvent();},{signal});
		element.addEventListener('focusout',e=>{
			if(element.contains(e.relatedTarget as Node|null))return;
			this.send('window-focus',{windowId:this.windowId,focused:false});
		},{signal});
		element.addEventListener('wheel',e=>this.scrollEvent(e),{signal,passive:false});
		document.addEventListener('vgtk:theme-changed',()=>{this.sizePush();queueMicrotask(()=>this.sizePop());},{signal});
		// terminal_window_new
		// (terminal_window_dropdown_new sets menubar and toolbar the same way)
		this.menubar.setVisible(visibilityValue(open.menubar,this.bool('misc-menubar-default')));
		this.toolbar.setVisible(visibilityValue(open.toolbar,this.bool('misc-toolbar-default')));
		if(!open.dropDown){
			this.gtkWindow.setProperty('decorated',visibilityValue(open.borders,this.bool('misc-borders-default')));
			this.isFullscreen=open.fullscreen&&this.fullscreenSupported;
			// g_object_bind_property misc-tab-position -> tab-pos, SYNC_CREATE
			this.notebook.setTabPos(tabPosition(this.pref('misc-tab-position')));
		}
		// terminal_app_open_window: set_drop_down, set_font, set_zoom_level
		this.dropDown=open.dropDown;
		if(open.font)this.font=open.font;
		this.zoom=open.zoom;
		ctx.root.style.overflow='hidden';
		// unmapped until window-show (gtk_widget_show at the end of
		// terminal_app_open_window): the session takes the WM client size
		// and placement from the first visible toplevel, which must already
		// carry force_resize_window's default size
		if(!open.dropDown){
			element.hidden=true;
			const frame=ctx.root.closest('.vo-window') as HTMLElement|null;
			if(frame)frame.style.visibility='hidden';
		}
		ctx.root.append(element);
		Object.assign(element.style,{width:'100%',height:'100%',minWidth:'0',minHeight:'0'});
		Object.assign(this.vbox.element.style,{width:'100%',height:'100%',minWidth:'0',minHeight:'0'});
		shared.windows.set(this.windowId,this);
		shared.sendAccelDefaults(ctx);
	}
	readonly windowId:WindowId;
	private pref(name:string):unknown{return this.shared.pref(name);}
	private bool(name:string):boolean{return Boolean(this.shared.pref(name));}
	// TerminalScreenWindow
	get window():GtkWindow{return this.gtkWindow;}
	get mountTransient():ViewContext['mountTransient']{return this.ctx.mountTransient;}

	// what the preferences and search dialogs take from their window
	private dialogHostCache?:TerminalPreferencesDialogHost;
	dialogHost():TerminalPreferencesDialogHost{
		return this.dialogHostCache??=this.shared.dialogHost(this.ctx,this.env);
	}
	// terminal_window_action_prefs_died
	private actionPrefsDied():void{
		this.preferencesDialog=null;
		this.nChildWindows--;
		if(this.dropDown)terminalUtilActivateWindow(this.gtkWindow);
	}

	// terminal_window_delete_event, for Close Window and the WM close button
	// (ViewProgram.deleteEvent). gtk_dialog_run is a promise here, so the
	// event is always stopped (TRUE) and the window closes itself after
	// terminal_window_confirm_close answers CONFIRMED_CLOSE_WINDOW.
	private deleting=false;
	deleteEvent():boolean{
		if(this.destroyed)return false;
		// one confirmation at a time, as gtk_dialog_run blocks further events
		if(this.deleting)return true;
		this.deleting=true;
		void this.confirmClose(null).then(response=>{
			if(response===CONFIRMED_CLOSE_WINDOW){
				// disconnect the Set Title handlers and avoid the page-removed calls
				this.titlePopover?.destroy();this.titlePopover=null;
				this.destroy();
			}else if(response===CONFIRMED_CLOSE_TAB&&this.active)this.doCloseTab(this.active);
		}).catch(report).finally(()=>{this.deleting=false;});
		return true;
	}

	// terminal_window_state_event, for a WM that reports fullscreen changes
	windowStateChanged(fullscreen:boolean):void{
		if(!this.gtkWindow.getProperty('visible'))return;
		this.isFullscreen=fullscreen;
		if(!this.isFullscreen&&this.dropDown)this.dropdownUpdateGeometry();
	}

	// terminal_window_scroll_event, when the screen let the wheel through
	private scrollEvent(e:WheelEvent):void{
		if(e.defaultPrevented)return;
		const zoom=scrollZoom(this.bool('misc-mouse-wheel-zoom'),eventModifiers(e),scrollDirection(e.deltaX,e.deltaY));
		if(zoom==='in')this.actionZoomIn();
		else if(zoom==='out')this.actionZoomOut();
		else return;
		e.preventDefault();
	}

	// terminal_window_map_event
	mapEvent():void{if(this.isFullscreen)this.wmFullscreen(true);}

	// terminal_window_focus_in_event, plus terminal_app_unset_urgent_bell
	// on focus-in-event and the app's focus tracking
	private focusInEvent():void{
		this.active?.resetActivity();
		this.unsetUrgentBell();
		this.send('window-focus',{windowId:this.windowId,focused:true});
	}
	// terminal_app_unset_urgent_bell (focus-in-event and key-release-event)
	private unsetUrgentBell():void{this.setUrgencyHint(false);}
	// gtk_window_set_urgency_hint, from terminal_screen_urgent_bell: the
	// GtkWindow state only, gdk_window_set_urgency_hint is a Broadway no-op
	setUrgencyHint(urgent:boolean):void{this.urgencyHint=urgent;}

	// terminal_window_key_press_event and the GtkWindow key press path:
	// gtk-menu-bar-accel, mnemonics, Tab accels, then the accel group, all
	// before the focus widget (the VTE) sees the key
	private keyPressEvent(e:KeyboardEvent):void{
		if(e.defaultPrevented||e.isComposing)return;
		this.handledKeys.add(e);
		// On Firefox, let Ctrl+Shift+V run its native "Paste without formatting"
		// action on the screen's hidden textarea so clipboardData is delivered
		// synchronously without triggering Firefox's floating Paste permission popup.
		const isFirefox=typeof navigator!=='undefined'&&navigator.userAgent.includes('Firefox');
		if(isFirefox&&e.ctrlKey&&e.shiftKey&&!e.altKey&&!e.metaKey&&e.key.toLowerCase()==='v'){
			const target=e.target as HTMLElement|null;
			const inEditable=target instanceof HTMLInputElement||target instanceof HTMLTextAreaElement||Boolean(target?.isContentEditable);
			if(!inEditable&&this.active&&matchingEntries(this.shared.accelMap,e).some(entry=>entry.callback==='terminal_window_action_paste')){
				if(this.active.prepareNativePaste()){
					e.stopPropagation();
					return;
				}
			}
		}
		if(this.handleKey(e)){e.preventDefault();e.stopPropagation();}
	}
	// TerminalScreenWindow.activateKey: the VTE asks before it handles a key
	activateKey(event:KeyboardEvent):boolean{
		if(this.handledKeys.has(event))return false;
		this.handledKeys.add(event);
		return this.handleKey(event);
	}
	handleKey(e:KeyEventLike):boolean{
		const map=this.shared.accelMap;
		// terminal_window_key_press_event: xfce_gtk_handle_tab_accels /
		// xfce_gtk_execute_tab_accel before chaining up to GtkWindow
		const tabPath=tabAccelPath(map,e);
		if(tabPath){
			const found=actionEntries.find(entry=>entry.accelPath===tabPath);
			if(found){this.runCallback(found.callback);return true;}
		}
		// gtk_window_activate_key: mnemonics run from the document listener
		// of label.ts, then the accel groups: closures until one returns TRUE
		for(const entry of matchingEntries(map,e))if(this.runCallback(entry.callback))return true;
		const widget=this.widgetAccels;
		if(widget)for(const entry of widget.entries){
			const key=map.lookupEntry(entry.accelPath);
			if(key&&accelMatches(e,key)&&entry.callback(widget.widget))return true;
		}
		// the go-to radio actions bound by terminal_window_update_tabs_menu
		for(const g of this.gotoAccels){
			const key=map.lookupEntry(g.path);
			if(key&&accelMatches(e,key)){this.actionGotoTab(g.index);return true;}
		}
		// then gtk_window_activate_menubar. terminal_app_update_accels empties
		// gtk-menu-bar-accel for shortcuts-no-menukey; GtkSettings is shared by
		// every port of the page, so the process-wide setting is applied here
		if(!this.bool('shortcuts-no-menukey')&&this.menubar.windowActivateMenubar(e))return true;
		return false;
	}

	// terminal_window_confirm_close; gtk_dialog_run is a promise here.
	// terminal_screen_has_foreground_process is asked from the worker.
	async confirmClose(screen:TerminalScreen|null):Promise<ConfirmResult>{
		const pages=this.pages();
		const confirm=this.bool('misc-confirm-close');
		const foreground=confirm?await Promise.all(pages.map(p=>p.queryForegroundProcess().catch(()=>p.hasForegroundProcess()))):[];
		const decision=confirmClose(confirm,screen!=null,pages.length,foreground,screen?pages.indexOf(screen):-1);
		if(typeof decision==='number')return decision;
		const dialog=new GtkDialog({title:'Warning',modal:true,'default-width':380,'destroy-with-parent':true});
		Object.assign(dialog.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
		dialog.addButton('Cancel',-6);
		let focus:GtkButton|undefined;
		if(decision.closeTab)focus=dialog.addButton('Close Tab',-7);
		if(decision.closeWindow)focus=dialog.addButton('Close Window',-8);
		const hbox=new GtkBox({orientation:'horizontal',spacing:6,'border-width':8,visible:true});
		dialog.getContentArea().packStart(hbox,true,true);
		hbox.packStart(new GtkImage({'icon-name':'dialog-warning','pixel-size':48,halign:'center',valign:'start',visible:true}),false,false);
		const vbox=new GtkBox({orientation:'vertical',spacing:6,visible:true});
		hbox.packStart(vbox,true,true);
		const label=new GtkLabel({'use-markup':true,xalign:0,visible:true});
		label.setMarkup('<span weight="bold" size="larger">'+escapeMarkup(decision.title)+'</span>\n\n'+escapeMarkup(decision.message));
		vbox.packStart(label,false,true);
		const checkbox=new GtkCheckButton({label:'Do not ask me again',visible:true});
		vbox.packStart(checkbox,false,false);
		dialog.showAll();
		queueMicrotask(()=>focus?.grabFocus());
		let doNotAsk=false;
		checkbox.connect('toggled',()=>{doNotAsk=checkbox.getActive();});
		const response=await runDialog(this,dialog);
		if(response===-8&&doNotAsk)this.shared.host.preferences.set('misc-confirm-close',false);
		return confirmResponse(response);
	}

	// terminal_window_size_push
	private sizePush():void{
		if(this.active){const size=this.active.getSize();this.gridWidth=size.columns;this.gridHeight=size.rows;}
	}
	// terminal_window_size_pop
	private sizePop():void{if(this.active)this.setSizeForceGrid(this.active,this.gridWidth,this.gridHeight);}
	// terminal_window_set_size_force_grid: not when the GDK state has
	// FULLSCREEN or TILED (Broadway never sets either) or for a drop-down
	private setSizeForceGrid(screen:TerminalScreen,width:number,height:number):void{
		if(screen.element.isConnected&&this.isRealized()&&!this.dropDown)screen.forceResizeWindow(this,width,height);
	}
	// gdk_window_get_state & (FULLSCREEN | TILED), and MAXIMIZED for the
	// screen: Broadway reports only the WM's maximize (vo-maximized), its
	// fullscreen and tiling are no-ops
	isMaximizedOrFullscreen():boolean{
		return Boolean(this.gtkWindow.element.closest('.vo-maximized'));
	}
	isRealized():boolean{return this.gtkWindow.element.isConnected;}
	// A GtkWindow keeps its focus widget while another window is active:
	// when the WM makes this frame active again (a transient dialog closed,
	// another window was used) the VTE of the active tab has the keyboard,
	// as in the wasm xfce4-terminal. The browser leaves DOM focus on the
	// body in that case, so keys after Save Contents or Preferences reached
	// nothing.
	private frameObserver?:MutationObserver;
	private focusActiveIfReady(frame:Element):void{
		if(this.destroyed||!frame.classList.contains('vo-active')||frame.classList.contains('vo-window-loading'))return;
		if((frame as HTMLElement).style.visibility==='hidden')return;
		const focus=document.activeElement;
		const canvas=this.active?.terminal.canvas;
		if(focus&&focus===canvas)return;
		const nonInteractiveContainer=!focus||focus===document.body||!frame.contains(focus)||focus===frame||focus===this.ctx.root||focus===this.gtkWindow.element||focus.classList.contains('vo-content')||focus.classList.contains('vo-titlebar');
		if(nonInteractiveContainer)this.active?.focus();
	}
	private watchFrameActive():void{
		const frame=this.gtkWindow.element.closest('.vo-window');
		if(!frame||this.frameObserver)return;
		let wasActive=frame.classList.contains('vo-active');
		let wasLoading=frame.classList.contains('vo-window-loading');
		this.frameObserver=new MutationObserver(()=>{
			const active=frame.classList.contains('vo-active');
			const loading=frame.classList.contains('vo-window-loading');
			if(active&&!loading&&(!wasActive||wasLoading))queueMicrotask(()=>this.focusActiveIfReady(frame));
			wasActive=active;
			wasLoading=loading;
		});
		this.frameObserver.observe(frame,{attributes:true,attributeFilter:['class']});
		const onFrameFocus=(e:FocusEvent)=>{
			if(this.destroyed)return;
			const target=e.target as HTMLElement|null;
			if(target&&(target===frame||target===this.ctx.root||target===this.gtkWindow.element||target.classList.contains('vo-content')))
				queueMicrotask(()=>this.focusActiveIfReady(frame));
		};
		const onCanvasBlur=(e:FocusEvent)=>{
			if(this.destroyed)return;
			const next=e.relatedTarget as HTMLElement|null;
			// If focus dropped to nothing/body or a non-interactive frame container while
			// this terminal window is still the active window and no menu/modal is open,
			// restore focus to the active VTE canvas.
			if(!next||next===document.body||next===frame||next===this.ctx.root||next===this.gtkWindow.element||next.classList.contains('vo-content')){
				queueMicrotask(()=>{
					if(this.destroyed||!frame.classList.contains('vo-active')||frame.classList.contains('vo-window-loading'))return;
					if(document.querySelector('.g-menu:not([hidden]), .vo-menu:not([hidden]), [aria-modal="true"]'))return;
					this.focusActiveIfReady(frame);
				});
			}
		};
		frame.addEventListener('focusin',onFrameFocus as EventListener,{signal:this.listeners.signal});
		this.gtkWindow.element.addEventListener('focusout',onCanvasBlur as EventListener,{signal:this.listeners.signal});
		this.listeners.signal.addEventListener('abort',()=>{this.frameObserver?.disconnect();this.frameObserver=undefined;});
		if(wasActive&&!wasLoading)queueMicrotask(()=>this.focusActiveIfReady(frame));
	}
	// gtk_widget_get_mapped: TRUE from the gtk_widget_show that ends
	// terminal_app_open_window. The WM shows the client element as soon as
	// the view mounts, so its client rects say nothing about GTK's map, and
	// the first force_resize_window must take the unmapped (pre-map) path
	// or the window opens at the WM's provisional size, one column short.
	private shown=false;
	isMapped():boolean{return this.shown&&this.gtkWindow.element.isConnected;}

	private installTabStyles():void{
		if(document.querySelector('style[data-xfce4-terminal-tabs]'))return;
		const style=document.createElement('style');style.dataset.xfce4TerminalTabs='';style.textContent=CSS_TABS;
		document.head.append(style);
	}
	// terminal_window_update_slim_tabs: one provider for the screen (document)
	private updateSlimTabs():void{
		const existing=document.querySelector('style[data-xfce4-terminal-slim-tabs]');
		if(!this.bool('misc-slim-tabs')){existing?.remove();return;}
		if(existing)return;
		const style=document.createElement('style');style.dataset.xfce4TerminalSlimTabs='';style.textContent=CSS_SLIM_TABS;
		document.head.append(style);
	}
	// terminal_window_update_mnemonic_modifier: per window, so other native
	// apps on the page keep their mnemonics
	private updateMnemonicModifier():void{
		this.gtkWindow.setMnemonicModifier(mnemonicModifier(this.bool('shortcuts-no-mnemonics')));
	}

	// terminal_window_notebook_page_switched
	private notebookPageSwitched(page:TerminalScreen|undefined):void{
		const active=page??null;
		if(this.active===active)return;
		this.lastActive=this.active;
		this.active=active;
		this.notifyTitle(active);
		active?.resetActivity();
		this.encodingAction?.setCharset(active?.getEncoding()??null);
		active?.widgetAppendAccels(this.accelGroup);
	}

	// terminal_window_close_tab_request
	async closeTabRequest(screen:TerminalScreen):Promise<void>{
		if(await this.confirmClose(screen)===CONFIRMED_CLOSE_TAB)this.doCloseTab(screen);
	}

	// terminal_window_notebook_page_added
	private notebookPageAdded(screen:TerminalScreen):void{
		screen.setToplevel(this);
		// a tab that came from another window (a notebook drop, a drop on a
		// screen or the window): the worker routes its PTY here now
		const owner=this.shared.owners.get(screen.screenId);
		this.shared.owners.set(screen.screenId,this.windowId);
		if(owner!==undefined&&owner!==this.windowId)this.send('screen-moved',{screenId:screen.screenId,windowId:this.windowId});
		this.screenSignals.set(screen,[
			screen.connect('get-context-menu',()=>this.getContextMenu()),
			screen.connect('notify::title',()=>this.notifyTitle(screen)),
			screen.connect('close-tab-request',()=>void this.closeTabRequest(screen).catch(report)),
			screen.connect('drag-data-received',(_s,drop:LocalDrop)=>this.notebookDragDataReceived(screen,drop)),
		]);
		if(this.font||this.zoom!==ZOOM_LEVEL_DEFAULT)screen.updateFont();
		if(this.active){
			const size=this.active.getSize();
			screen.setSize(size.columns,size.rows);
			this.notebookShowTabs();
		}else if(this.dropDown){
			const size=this.dropdownGetSize(screen);
			screen.setSize(size.columns,size.rows);
		}
		screen.widgetAppendAccels(this.accelGroup);
		if(this.tabsMenu)this.updateTabsMenu(this.tabsMenu);
	}

	// terminal_window_notebook_page_removed
	private notebookPageRemoved(child:TerminalScreen):void{
		for(const id of this.screenSignals.get(child)??[])child.disconnect(id);
		this.screenSignals.delete(child);
		if(child.getToplevel()===this)child.setToplevel(null);
		if(this.destroyed)return;
		if(this.notebook.getNPages()===0){this.destroy();return;}
		if(child===this.lastActive)this.lastActive=null;
		this.notebookShowTabs();
		this.notebookPageSwitched(this.notebook.getNthPage(this.notebook.getCurrentPage()) as TerminalScreen|undefined);
		if(this.tabsMenu)this.updateTabsMenu(this.tabsMenu);
		// the GtkWindow focus widget was in the removed page: GTK moves focus
		// to the page the notebook switched to, the browser to the body
		// (Firefox, Ctrl+Shift+W), and keys after closing a tab were lost
		const focus=document.activeElement;
		if((!focus||focus===document.body||child.element.contains(focus))&&this.gtkWindow.element.closest('.vo-window')?.classList.contains('vo-active'))this.active?.focus();
	}

	private pendingMiddleClose:TerminalScreen|null=null;
	// terminal_window_notebook_event_in_allocation over the tab widgets
	private tabAt(x:number,y:number):{page:TerminalScreen;index:number}|undefined{
		for(const [index,page] of this.pages().entries()){
			const label=this.notebook.getTabLabel(page);
			if(!label||!label.element.isConnected)continue;
			const target=label.element.closest('.g-tab')??label.element;
			const r=target.getBoundingClientRect();
			if((r.width||r.height)&&x>=r.left&&x<=r.right&&y>=r.top&&y<=r.bottom)return {page,index};
		}
		return undefined;
	}
	private notebookAuxClickEvent(e:MouseEvent):boolean{
		const hit=this.tabAt(e.clientX,e.clientY);
		const alreadyHandled=this.pendingMiddleClose;
		this.pendingMiddleClose=null;
		if(!hit)return false;
		if(alreadyHandled!==hit.page&&this.bool('misc-tab-close-middle-click'))void this.closeTabRequest(hit.page).catch(report);
		return true;
	}
	// terminal_window_notebook_button_press_event; count 2 is GDK_2BUTTON_PRESS
	private notebookButtonPressEvent(e:MouseEvent,count:number):boolean{
		const button=e.button+1;
		if(button===1){
			if(count===2){
				const target=e.target instanceof Element?e.target:null;
				if(target?.closest('button, .g-arrow'))return false;
				const hit=this.tabAt(e.clientX,e.clientY);
				if(hit){
					if(hit.page!==this.active)this.notebook.setCurrentPage(hit.index);
					this.actionSetTitle();
					return true;
				}
				if(target?.closest('.g-header')){
					this.actionNewTab();
					return true;
				}
			}
			return false;
		}
		if(count!==1||button>3)return false;
		const hit=this.tabAt(e.clientX,e.clientY);
		if(!hit)return false;
		if(button===2){
			this.pendingMiddleClose=hit.page;
			setTimeout(()=>{if(this.pendingMiddleClose===hit.page)this.pendingMiddleClose=null;},1000);
			if(this.bool('misc-tab-close-middle-click'))void this.closeTabRequest(hit.page).catch(report);
		}else{
			this.notebook.setCurrentPage(hit.index);
			const menu=new GtkMenu({visible:false});
			this.updateTabsMenu(menu);
			menu.connect('deactivate',()=>queueMicrotask(()=>menu.destroy()));
			menu.popupAtPointer(e);
		}
		return true;
	}
	// terminal_window_notebook_button_release_event
	private notebookButtonReleaseEvent():void{this.active?.focus();}
	// XfceNotebook scroll_event over the tab strip; the pages (VTE) take
	// their own wheel events
	private notebookScrollEvent(e:WheelEvent):void{
		const target=e.target as Node|null;
		if(this.pages().some(p=>p.element.contains(target)))return;
		const action=notebookScroll(eventModifiers(e),scrollDirection(e.deltaX,e.deltaY),e.deltaX,e.deltaY,tabPositions.indexOf(this.notebook.getTabPos()));
		if(action===null)return;
		e.preventDefault();
		if(action==='next')this.notebook.nextPage();
		else if(action==='prev')this.notebook.prevPage();
	}

	// terminal_window_notebook_drag_data_received; drop.data.value is the
	// vgtk GTK_NOTEBOOK_TAB token (the selection data's GtkWidget pointer)
	notebookDragDataReceived(widget:TerminalScreen|null,drop:LocalDrop):boolean{
		if(drop.data.type!=='GTK_NOTEBOOK_TAB')return false;
		const target=widget??this.active;
		// get the source notebook (other window) and the dragged screen;
		// a tab of another terminal process is no TerminalScreen of ours
		const notebook=notebookTabDragSource(drop.data.value);
		const page=notebookTabDragPage(drop.data.value);
		const screen=page instanceof TerminalScreen&&this.shared.screens.get(page.screenId)===page?page:undefined;
		const source=notebook&&[...this.shared.windows.values()].find(w=>w.notebook===notebook);
		if(!screen||!source)return false;
		// leave if we dropped in the same screen and there is only one page
		// in the notebook (window will close before we insert)
		if(source.notebook.getNPages()<2&&screen===target)return false;
		const origin=(widget??this.gtkWindow).element.getBoundingClientRect().left;
		const labels=this.pages().map(p=>{const r=this.notebook.getTabLabel(p)?.element.getBoundingClientRect();return {x:r?r.left:0,width:r?r.width:0};});
		const i=dropPosition(origin+drop.x,labels);
		// same notebook: a simple reorder
		if(source===this){this.notebook.reorderChild(screen,i);return true;}
		source.notebook.detachTab(screen);
		this.add(screen);
		this.notebook.reorderChild(screen,i);
		return true;
	}
	// terminal_window_notebook_create_window: NEW_WINDOW_WITH_SCREEN; the
	// worker opens the window and sends it window-adopt-screen
	notebookCreateWindow(child:TerminalScreen,x:number,y:number):null{
		if(this.notebook.getNPages()>=2){
			const size=child.getSize();
			this.notebook.detachTab(child);
			this.send('new-window',{fromWindow:this.windowId,inheritFrom:null,screen:child.screenId,x,y,columns:size.columns,rows:size.rows,fromDropDown:this.dropDown});
		}
		return null;
	}
	// terminal_window_get_context_menu (accel labels hidden)
	private getContextMenu():GtkMenu{
		const menu=new GtkMenu({visible:false});
		this.buildMenu(menu,contextMenu(this.menuState()),true);
		menu.connect('deactivate',()=>queueMicrotask(()=>menu.destroy()));
		return menu;
	}
	// terminal_window_notify_title
	private notifyTitle(screen:TerminalScreen|null):void{
		if(screen!==this.active||!screen)return;
		const title=screen.getTitle();
		this.gtkWindow.setProperty('title',title);
		this.send('window-title',{windowId:this.windowId,title});
	}
	// terminal_window_action_set_encoding
	private actionSetEncoding(charset:string|null):void{
		if(!this.active)return;
		this.active.setEncoding(charset);
		this.encodingAction?.setCharset(this.active.getEncoding());
	}
	// terminal_window_get_working_directory
	private getWorkingDirectory():string|null{
		return workingDirectory(this.bool('use-default-working-dir'),(this.pref('default-working-dir') as string|null)??null,this.active?.getWorkingDirectory());
	}

	// terminal_window_action_new_tab: the worker spawns the child and
	// answers with screen-open (terminal_window_add then runs)
	private actionNewTab():boolean{
		this.send('new-tab',{windowId:this.windowId,inheritFrom:this.active?.screenId??null,directory:this.getWorkingDirectory()});
		return true;
	}
	// terminal_window_action_new_window (NEW_WINDOW, terminal_app_new_window)
	private actionNewWindow():boolean{
		const directory=this.getWorkingDirectory();
		const size=this.active?.getSize();
		if(directory!=null)this.send('new-window',{fromWindow:this.windowId,inheritFrom:this.active?.screenId??null,directory,font:this.font,zoom:this.zoom,
			...(size?{columns:size.columns,rows:size.rows}:{})});
		return true;
	}
	// terminal_window_action_open_folder: xdg-open of the directory
	private actionOpenFolder():boolean{
		const directory=this.active?.getWorkingDirectory();
		if(directory!=null)void this.shared.request(this.ctx,'open-folder',{directory}).catch(error=>xfceDialogShowError(this,this.gtkWindow,errorText(error),'Failed to open directory'));
		return true;
	}
	// terminal_window_action_undo_close_tab; screen-open comes back with the
	// stored position (>= 0), see screenOpen
	private readonly restoreCurrent:(TerminalScreen|null)[]=[];
	private actionUndoCloseTab():boolean{
		const tab=this.closedTabs.popTail();
		if(!tab)return true;
		const attr:TabRestore={command:null,directory:tab.directory,title:tab.title,initialTitle:null,colorText:tab.colorText,colorBg:tab.colorBg,
			colorTitle:tab.colorTitle,dynamicTitleMode:4,position:tab.position,hold:false,active:tab.active};
		this.restoreCurrent.push(this.active);
		this.send('new-tab',{windowId:this.windowId,inheritFrom:null,restore:{attr,columns:this.gridWidth,rows:this.gridHeight}});
		return true;
	}
	// terminal_window_action_detach_tab
	private actionDetachTab():boolean{if(this.active)this.notebookCreateWindow(this.active,-1,-1);return true;}
	// terminal_window_action_close_tab
	private actionCloseTab():boolean{if(this.active)void this.closeTabRequest(this.active).catch(report);return true;}
	// terminal_window_action_close_other_tabs
	private actionCloseOtherTabs():boolean{
		if(!this.active)return true;
		this.notebook.reorderChild(this.active,0);
		void (async()=>{
			for(let n=this.notebook.getNPages()-1;n>0;n--){
				const page=this.notebook.getNthPage(n) as TerminalScreen|undefined;
				if(page)await this.closeTabRequest(page);
			}
		})().catch(report);
		return true;
	}
	// terminal_window_action_close_window: gtk_window_close -> delete-event
	private actionCloseWindow():boolean{this.deleteEvent();return true;}
	private actionCopy():boolean{this.active?.copyClipboard();return true;}
	private actionCopyHtml():boolean{this.active?.copyClipboardHtml();return true;}
	private actionPaste():boolean{this.active?.pasteClipboard();return true;}
	private actionPasteSelection():boolean{this.active?.pastePrimary();return true;}
	private actionSelectAll():boolean{this.active?.selectAll();return true;}
	// copy_input_popover_close
	private copyInputPopoverClose(popover:GtkPopover):void{
		if(this.dropDown)terminalUtilActivateWindow(this.gtkWindow);
		popover.destroy();
		this.active?.focus();
	}
	// copy_input_popover_do_copy
	private copyInputPopoverDoCopy(entry:GtkEntry):void{for(const screen of this.pages())screen.feedText(entry.getText());}
	// terminal_window_action_copy_input
	private actionCopyInput():boolean{
		const popover=new GtkPopover({'relative-to':this.menubar,position:'bottom'});
		const box=new GtkBox({orientation:'horizontal',spacing:6,'border-width':6,visible:true});
		popover.add(box);
		box.add(new GtkLabel({label:'Copy Input:',visible:true}));
		const entry=new GtkEntry({'tooltip-text':'Enter the text to be copied to all tabs','activates-default':true,visible:true});
		box.add(entry);
		entry.connect('activate',()=>this.copyInputPopoverDoCopy(entry));
		const button=new GtkButton({relief:'none','tooltip-text':'Copy input',visible:true});
		button.add(new GtkImage({'icon-name':'edit-copy-symbolic','pixel-size':16,visible:true}));
		box.add(button);
		button.connect('clicked',()=>this.copyInputPopoverDoCopy(entry));
		popover.connect('closed',()=>this.copyInputPopoverClose(popover));
		popover.popup();entry.grabFocus();
		return true;
	}
	// terminal_window_action_prefs
	private actionPrefs():boolean{
		if(!this.preferencesDialog){
			this.preferencesDialog=terminalPreferencesDialogNew(this.dialogHost(),this.dropDown,this.dropDown);
			this.nChildWindows++;
			this.preferencesDialog.connect('destroy',()=>this.actionPrefsDied());
		}
		// gtk_window_set_transient_for + gtk_window_present
		this.preferencesDialog.presentFor(this.dialogHost());
		return true;
	}
	// terminal_window_action_toggle_menubar (F10 with the menubar hidden);
	// hide_menubar on the bar's deactivate, connected once
	private actionToggleMenubar():boolean{
		if(!this.menubar.getProperty('visible')&&!this.bool('shortcuts-no-menukey')){
			this.menubar.show();
			this.menubar.selectFirst(true);
			const id=this.menubar.connect('deactivate',()=>{this.menubar.disconnect(id);this.menubar.hide();});
			return true;
		}
		return false;
	}
	// terminal_window_action_show_menubar
	private actionShowMenubar():boolean{
		this.sizePush();this.menubar.setVisible(!this.menubar.getProperty('visible'));this.sizePop();
		return true;
	}
	// terminal_window_action_toggle_toolbar
	private actionToggleToolbar():boolean{
		this.sizePush();this.toolbar.setVisible(!this.toolbar.getProperty('visible'));this.sizePop();
		return true;
	}
	// terminal_window_action_toggle_borders: GtkWindow:decorated; the frame
	// stays, gdk_window_set_decorations is a Broadway no-op
	private actionToggleBorders():boolean{
		this.gtkWindow.setProperty('decorated',!this.gtkWindow.getProperty('decorated'));
		return true;
	}
	// terminal_window_action_fullscreen
	private actionFullscreen():boolean{
		if(this.gtkWindow.getProperty('visible')){
			this.isFullscreen=!this.isFullscreen;
			this.wmFullscreen(this.isFullscreen);
		}
		return true;
	}
	// gtk_window_fullscreen / gtk_window_unfullscreen: gdk_window_fullscreen
	// is a no-op in gdk/broadway/gdkwindow-broadway.c, as in the wasm build
	private wmFullscreen(_fullscreen:boolean):void{}
	// terminal_window_action_readonly / scroll_on_output
	private actionReadonly():boolean{
		if(!this.active)return false;
		this.active.setInputEnabled(!this.active.getInputEnabled());
		return true;
	}
	private actionScrollOnOutput():boolean{
		if(!this.active)return false;
		this.active.setScrollOnOutput(!this.active.getScrollOnOutput());
		return true;
	}
	// terminal_window_action_zoom_in / _out / _reset
	private zoomTo(level:number|null):boolean{
		if(!this.active)return false;
		if(level!==null){this.zoom=level;this.zoomUpdateScreens();}
		return true;
	}
	private actionZoomIn():boolean{return this.zoomTo(zoomIn(this.zoom));}
	private actionZoomOut():boolean{return this.zoomTo(zoomOut(this.zoom));}
	private actionZoomReset():boolean{return this.zoomTo(zoomReset(this.zoom));}
	// terminal_window_action_prev_tab / next_tab
	private actionPrevTab():boolean{if(!this.canGoLeft())return false;this.switchTab(true);return true;}
	private actionNextTab():boolean{if(!this.canGoRight())return false;this.switchTab(false);return true;}
	// terminal_window_action_last_active_tab
	private actionLastActiveTab():boolean{
		if(this.lastActive)this.notebook.setCurrentPage(this.notebook.pageNum(this.lastActive));
		return true;
	}
	// terminal_window_action_move_tab_left / right
	private actionMoveTabLeft():boolean{if(!this.canGoLeft())return false;this.moveTab(true);return true;}
	private actionMoveTabRight():boolean{if(!this.canGoRight())return false;this.moveTab(false);return true;}
	// terminal_window_action_goto_tab (the radio action's value)
	private actionGotoTab(page:number):boolean{
		if(page<this.notebook.getNPages())this.notebook.setCurrentPage(page);
		return true;
	}

	// title_popover_close
	private titlePopoverClose():void{
		if(!this.titlePopover)return;
		if(this.dropDown)terminalUtilActivateWindow(this.gtkWindow);
		const popover=this.titlePopover;this.titlePopover=null;
		popover.destroy();
		this.active?.focus();
	}
	// title_popover_help: the "Set Title" paragraph of the "Usage" section
	private titlePopoverHelp():void{void this.showHelp('usage#to_change_the_terminal_title').catch(report);}
	// terminal_window_action_set_title
	private actionSetTitle():boolean{
		const screen=this.active;
		if(!screen)return false;
		if(!this.titlePopover){
			const tabLabel=this.notebook.getProperty('show-tabs')?this.notebook.getTabLabel(screen):undefined;
			const popover=this.titlePopover=new GtkPopover({'relative-to':tabLabel??this.menubar,position:'bottom'});
			const box=new GtkBox({orientation:'horizontal',spacing:6,'border-width':6,visible:true});
			popover.add(box);
			box.packStart(new GtkLabel({label:'Title:',visible:true}),false,true);
			const entry=new GtkEntry({'tooltip-text':'Enter the title for the current terminal tab','activates-default':true,visible:true});
			box.packStart(entry,true,true);
			entry.setIconFromIconName('secondary','edit-clear');
			entry.setIconTooltipText('secondary','Reset');
			// title_popover_clear
			entry.connect('icon-release',(_e,position:string)=>{if(position==='secondary')entry.setText('');});
			entry.connect('activate',()=>this.titlePopoverClose());
			// g_object_bind_property custom-title <-> text, BIDIRECTIONAL | SYNC_CREATE
			entry.setText(screen.getCustomTitle()??'');
			entry.connect('changed',()=>{if((screen.getCustomTitle()??'')!==entry.getText())screen.setCustomTitle(entry.getText());});
			const binding=screen.connect('notify::custom-title',()=>{const t=screen.getCustomTitle()??'';if(entry.getText()!==t)entry.setText(t);});
			popover.connect('destroy',()=>screen.disconnect(binding));
			const help=new GtkButton({relief:'none','tooltip-text':'Help',visible:true});
			help.add(new GtkImage({'icon-name':'help-browser','pixel-size':16,visible:true}));
			help.connect('clicked',()=>this.titlePopoverHelp());
			box.packStart(help,true,true);
			const close=new GtkButton({relief:'none','tooltip-text':'Close',visible:true});
			close.add(new GtkImage({'icon-name':'window-close-symbolic','pixel-size':16,visible:true}));
			close.connect('clicked',()=>this.titlePopoverClose());
			box.packStart(close,true,true);
			popover.connect('closed',()=>this.titlePopoverClose());
			popover.popup();entry.grabFocus();
		}
		return true;
	}
	// terminal_window_action_set_title_color
	private actionSetTitleColor():boolean{
		const dialog=gtkColorChooserDialogNew('Choose title color',this.gtkWindow),screen=this.active;
		dialog.addButton('Reset',-9);
		void runDialog(this,dialog).then(response=>{
			if(response===-5)screen?.setCustomTitleColor(gdkRgbaToString(dialog.getRgba()));
			else if(response===-9)screen?.setCustomTitleColor(null);
		}).catch(report);
		return true;
	}
	// terminal_window_action_search_response
	private actionSearchResponse(response:number):void{
		if(response===TERMINAL_RESPONSE_SEARCH_NEXT)this.actionSearchNext();
		else if(response===TERMINAL_RESPONSE_SEARCH_PREV)this.actionSearchPrev();
		else{
			if(this.dropDown)terminalUtilActivateWindow(this.gtkWindow);
			this.nChildWindows--;
			// gtk_widget_hide: the transient WM frame goes with it
			this.searchDialog?.hide();
			this.releaseSearch?.();this.releaseSearch=undefined;
		}
	}
	// terminal_window_action_search
	private actionSearch():boolean{
		if(!this.searchDialog){
			const map=this.shared.accelMap;
			const dialog=this.searchDialog=terminalSearchDialogNew({preferences:this.dialogHost().preferences,
				accelFor:path=>{const key=map.lookupEntry(path);return key?acceleratorName(key):undefined;}});
			dialog.connect('response',(_d,response:number)=>this.actionSearchResponse(response));
			// gtk_widget_hide_on_delete
			dialog.connect('delete-event',()=>true);
		}
		// increase child counter
		if(!this.searchDialog.getVisible())this.nChildWindows++;
		// transient-for and destroy-with-parent: mapped on this window
		if(!this.releaseSearch){
			const mount=this.ctx.mountTransient;
			if(!mount)throw Error('Native terminal dialog requires ViewContext.mountTransient');
			this.releaseSearch=mount(this.searchDialog);
		}
		this.searchDialog.present();
		return true;
	}
	// prepare_regex
	private prepareRegex():boolean{
		if(!this.searchDialog||!this.active)return false;
		let regex:ReturnType<TerminalSearchDialog['getRegex']>;
		try{regex=this.searchDialog.getRegex();}
		catch(error){void xfceDialogShowError(this,this.gtkWindow,errorText(error),'Failed to create the regular expression').catch(report);return false;}
		this.active.searchSetGregex(regex,this.searchDialog.getWrapAround());
		return true;
	}
	// terminal_window_action_search_next / prev
	private actionSearchNext():boolean{if(this.prepareRegex())this.active?.searchFindNext();return true;}
	private actionSearchPrev():boolean{if(this.prepareRegex())this.active?.searchFindPrevious();return true;}
	// terminal_window_action_save_contents: the guest file chooser lists
	// folders through the worker (list-directory), the worker writes the
	// file (g_file_replace, save-contents)
	private actionSaveContents():boolean{
		const screen=this.active;
		if(!screen)return false;
		const mount=this.ctx.mountTransient;
		const dialog=new GtkFileChooserDialog({title:'Save contents...',action:'save','do-overwrite-confirmation':true,modal:true,'destroy-with-parent':true},{
			mount:mount?d=>mount(d):undefined,
			queryInfo:async path=>(await this.shared.request(this.ctx,'query-info',{path})) as unknown as GuestFileEntry|null,
			makeDirectory:async path=>{await this.shared.request(this.ctx,'make-directory',{path});},
		});
		// the listing of a folder, also for the chooser's parent probes
		// (negative generations)
		dialog.connect('folder-requested',(_d,path:string,generation:number)=>{
			void this.shared.request(this.ctx,'list-directory',{path})
				.then(value=>dialog.setDirectory(path,value as unknown as GuestFileEntry[],generation))
				.catch(error=>dialog.setDirectoryError(path,errorText(error),generation));
		});
		// save to current working directory
		dialog.setCurrentFolder(screen.getWorkingDirectory()||'/');
		void runDialog(this,dialog).then(async response=>{
			if(response!==-3)return;
			const path=dialog.getFilename();
			if(path==null)return;
			// g_file_replace + terminal_screen_save_contents in the worker
			try{await this.shared.request(this.ctx,'save-contents',{path,bytes:screen.saveContents()});}
			catch(error){await xfceDialogShowError(this,this.gtkWindow,errorText(error),'Failed to save terminal contents');}
		}).catch(report);
		return true;
	}
	// terminal_window_action_reset / reset_and_clear / send_signal
	private actionReset():boolean{this.active?.reset(false);return true;}
	private actionResetAndClear():boolean{this.active?.reset(true);return true;}
	private actionSendSignal(signal:number):void{this.active?.sendSignal(signal);}
	// terminal_window_action_contents
	private actionContents():boolean{
		if(this.dropDown)this.dropdownIgnoreNextFocusOutEvent();
		void this.showHelp(null).catch(report);
		return true;
	}
	// terminal_window_action_about
	private actionAbout():boolean{
		if(this.dropDown)this.dropdownIgnoreNextFocusOutEvent();
		terminalUtilShowAboutDialog(this.gtkWindow,this,uri=>this.openUri(uri));
		return true;
	}
	// terminal_window_action_do_nothing: the go-to entries only name accel paths
	private actionDoNothing():boolean{return false;}
	// terminal_window_zoom_update_screens
	private zoomUpdateScreens():void{for(const screen of this.pages())screen.updateFont();}
	// terminal_window_switch_tab
	private switchTab(left:boolean):void{
		this.notebook.setCurrentPage(switchTabTarget(this.notebook.getCurrentPage(),this.notebook.getNPages(),left));
	}
	// terminal_window_move_tab
	private moveTab(left:boolean):void{
		const page=this.notebook.getCurrentPage(),child=this.notebook.getNthPage(page);
		if(child)this.notebook.reorderChild(child,moveTabTarget(page,this.notebook.getNPages(),left));
	}
	// terminal_window_do_close_tab
	private doCloseTab(screen:TerminalScreen):void{
		this.closedTabs.pushTail(closedTabAttr(screen===this.active,this.notebook.pageNum(screen),screen.getWorkingDirectory(),screen.getCustomTitle(),
			screen.getCustomFgColor(),screen.getCustomBgColor(),screen.getCustomTitleColor()));
		if(screen===this.active&&this.lastActive)this.notebook.setCurrentPage(this.notebook.pageNum(this.lastActive));
		if(screen!==this.active)this.active?.widgetAppendAccels(this.accelGroup);
		screen.destroy();
	}

	// terminal_window_add
	add(screen:TerminalScreen):void{
		screen.show();
		const label=screen.getTabLabel();
		const position=this.bool('misc-new-tab-adjacent')?newTabPosition(true,this.active?this.notebook.pageNum(this.active):-1):-1;
		const page=this.notebook.insertPage(screen,label,position);
		this.notebook.setTabExpand(screen,true);
		this.notebook.setTabFill(screen,true);
		// allow tab sorting and dnd
		this.notebook.setTabReorderable(screen,true);
		this.notebook.setTabDetachable(screen,true);
		if(this.scrollbarVisibility!==VISIBILITY_DEFAULT)screen.updateScrollingBar();
		this.notebook.setCurrentPage(page);
		screen.focus();
	}
	// terminal_window_get_active
	getActive():TerminalScreen|null{return this.active;}
	// terminal_window_notebook_show_tabs
	notebookShowTabs():void{
		const show=showTabs(this.notebook.getNPages(),this.bool(this.dropDown?'dropdown-always-show-tabs':'misc-always-show-tabs'));
		if(Boolean(this.notebook.getProperty('show-tabs'))!==show){
			this.sizePush();
			this.notebook.setProperty('show-tabs',show);
			this.sizePop();
		}
	}
	// terminal_window_get_restart_command
	getRestartCommand():string[]{
		return restartCommand({gridSize:this.active?this.active.getSize():null,display:null,role:String(this.gtkWindow.getProperty('role')??'')||null,
			workspace:-1,fullscreen:this.isFullscreen,menubar:Boolean(this.menubar.getProperty('visible')),
			decorated:Boolean(this.gtkWindow.getProperty('decorated')),toolbar:Boolean(this.toolbar.getProperty('visible')),
			zoom:this.zoom,font:this.font,tabs:this.pages().map(p=>({command:p.getRestartCommand(),active:p===this.active}))});
	}
	// terminal_window_set_grid_size, has_children, get_vbox, get_notebook,
	// get/set_font, scrollbar visibility, zoom level, drop-down
	setGridSize(width:number,height:number):void{this.gridWidth=width;this.gridHeight=height;}
	hasChildren():boolean{return this.nChildWindows!==0;}
	getVbox():GtkWidget{return this.vbox;}
	getNotebook():GtkNotebook{return this.notebook;}
	getFont():string|null{return this.font;}
	setFont(font:string):void{this.font=font;}
	getScrollbarVisibility():number{return this.scrollbarVisibility;}
	setScrollbarVisibility(visibility:number):void{this.scrollbarVisibility=visibility;}
	getZoomLevel():number{return this.zoom;}
	setZoomLevel(zoom:number):void{this.zoom=zoom;}
	isDropDown():boolean{return this.dropDown;}
	setDropDown(dropDown:boolean):void{this.dropDown=dropDown;}
	// terminal_window_get_menubar_height / get_toolbar_height
	getMenubarHeight():number{return this.menubar.getProperty('visible')?this.menubar.getPreferredHeight().natural:0;}
	getToolbarHeight():number{return this.toolbar.getProperty('visible')?this.toolbar.getPreferredHeight().natural:0;}

	// terminal_window_create_menu; the submenu "show" handler (update_*_menu)
	// runs before each popup
	private createMenu(name:ActionName):void{
		const item=new GtkMenuItem({label:getActionEntry(name).label,'use-underline':true,visible:true});
		this.menubar.append(item);
		const menu=new GtkMenu();
		item.setSubmenu(menu);
		// cb_update_menu on the submenu's "show"
		menu.connect('show',()=>this.updateMenu(name,menu));
		this.menubarMenus.push({item,menu,name});
		if(name==='tabs-menu')this.tabsMenu=menu;
	}
	private updateMenu(name:ActionName,menu:GtkMenu):void{
		const s=this.menuState();
		if(name==='tabs-menu'){this.updateTabsMenu(menu);return;}
		const nodes=name==='file-menu'?fileMenu(s):name==='edit-menu'?editMenu(s):name==='view-menu'?viewMenu(s):name==='terminal-menu'?terminalMenu(s):helpMenu();
		this.menuClean(menu);this.buildMenu(menu,nodes,false);
	}
	// terminal_window_menu_clean
	private menuClean(menu:GtkMenu):void{for(const child of menu.getChildren())child.destroy();}
	menuState():WindowMenuState{
		const a=this.active,pages=this.pages();
		return {nPages:pages.length,page:a?pages.indexOf(a):-1,closedTabs:!this.closedTabs.isEmpty(),lastActive:this.lastActive!=null,
			cycleTabs:this.bool('misc-cycle-tabs'),hasSelection:a?.hasSelection()??false,inputEnabled:a?.getInputEnabled()??false,
			scrollOnOutput:a?.getScrollOnOutput()??false,canSearch:a?.searchHasGregex()??false,zoom:this.zoom,
			menubarVisible:Boolean(this.menubar.getProperty('visible')),toolbarVisible:Boolean(this.toolbar.getProperty('visible')),
			decorated:Boolean(this.gtkWindow.getProperty('decorated')),fullscreen:this.isFullscreen,titles:pages.map(p=>p.getTitle())};
	}
	// xfce_gtk_menu_item_new_from_action_entry and _toggle_, the AS_SUBMENU
	// items, the signal items and the go-to radio actions;
	// xfce_gtk_menu_item_set_accel_label shows the accel map entry
	private buildMenu(menu:GtkMenu,nodes:readonly MenuNode[],hideAccels:boolean):void{
		let group:GtkRadioMenuItem|undefined;
		const accel=(path:string)=>hideAccels?'':acceleratorLabel(this.shared.accelMap.lookupEntry(path)??{key:'',mods:0});
		for(let i=0;i<nodes.length;i++){
			const node=nodes[i];
			let item:GtkMenuItem;
			switch(node.kind){
				case 'separator':
					if(i===nodes.length-1)continue;
					menu.append(new GtkSeparatorMenuItem({visible:true}));
					continue;
				case 'action':{
					const e=getActionEntry(node.name);
					item=e.type==='image-menu-item'?new GtkImageMenuItem({label:e.label,'use-underline':true,'icon-name':e.icon??undefined,accelerator:accel(e.accelPath),visible:true})
						:new GtkMenuItem({label:e.label,'use-underline':true,accelerator:accel(e.accelPath),visible:true});
					if(e.tooltip!=null)item.setProperty('tooltip-text',e.tooltip);
					item.setSensitive(node.sensitive);
					item.connect('activate',()=>this.runCallback(e.callback));
					break;
				}
				case 'toggle':{
					const e=getActionEntry(node.name);
					item=new GtkCheckMenuItem({label:e.label,'use-underline':true,active:node.active,accelerator:accel(e.accelPath),visible:true});
					if(e.tooltip!=null)item.setProperty('tooltip-text',e.tooltip);
					item.connect('activate',()=>this.runCallback(e.callback));
					break;
				}
				case 'submenu':{
					item=new GtkMenuItem({label:node.label,visible:true});
					const sub=new GtkMenu({visible:false});
					this.buildMenu(sub,node.items,hideAccels);
					item.setSubmenu(sub);
					break;
				}
				case 'encoding':
					if(!this.encodingAction)continue;
					item=this.encodingAction.createMenuItem();
					break;
				case 'signal':{
					const signal=node.signal;
					item=new GtkMenuItem({label:node.label,'use-underline':true,visible:true});
					item.connect('activate',()=>this.actionSendSignal(signal));
					break;
				}
				case 'goto':{
					const index=node.index;
					const radio:GtkRadioMenuItem=new GtkRadioMenuItem({label:node.label,'use-underline':false,group,active:node.active,
						accelerator:node.accelPath?accel(node.accelPath):'',visible:true});
					group??=radio;
					radio.setSensitive(node.sensitive);
					radio.connect('activate',()=>{if(radio.getActive())this.actionGotoTab(index);});
					item=radio;
					break;
				}
			}
			menu.append(item);
		}
	}
	// terminal_window_update_tabs_menu, which also binds the go-to accels of
	// every page with a non-empty accel map entry
	private updateTabsMenu(menu:GtkMenu):void{
		const map=this.shared.accelMap;
		const nodes=tabsMenu(this.menuState(),path=>Boolean(map.lookupEntry(path)?.key));
		this.gotoAccels=nodes.flatMap(n=>n.kind==='goto'&&n.accelPath?[{path:n.accelPath,index:n.index}]:[]);
		this.menuClean(menu);this.buildMenu(menu,nodes,false);
	}
	// terminal_window_update_goto_accels
	updateGotoAccels():void{if(this.tabsMenu)this.updateTabsMenu(this.tabsMenu);}
	// terminal_window_can_go_left / right
	private canGoLeft():boolean{return canGoLeft(this.bool('misc-cycle-tabs'),this.notebook.getNPages(),this.active?this.notebook.pageNum(this.active):-1);}
	private canGoRight():boolean{return canGoRight(this.bool('misc-cycle-tabs'),this.notebook.getNPages(),this.active?this.notebook.pageNum(this.active):-1);}

	// terminal_window_init toolbar (xfce_gtk_tool_button_new_from_action_entry,
	// gtk_separator_tool_item_new: vgtk has no GtkSeparatorToolItem, a tool
	// item holding a vertical GtkSeparator stands in)
	private createToolbar():void{
		for(const [position,name] of toolbarItems.entries()){
			let item:GtkToolItem;
			if(name==='separator'){
				item=new GtkToolItem({visible:true});
				item.add(new GtkSeparator({orientation:'vertical',visible:true}));
			}else if(name==='expand'){
				item=new GtkToolItem({visible:true});
				item.setExpand(true);
			}else{
				const e=getActionEntry(name);
				const button=new GtkToolButton(new GtkImage({'icon-name':e.icon??'','pixel-size':-1,visible:true}),e.label);
				if(e.tooltip!=null)button.setProperty('tooltip-text',e.tooltip);
				button.connect('clicked',()=>this.runCallback(e.callback));
				item=button;
			}
			this.toolbar.insert(item,position);
		}
		this.toolbar.showAll();
	}

	// the XfceGtkActionEntry callbacks, by C name
	runCallback(callback:string|null):boolean{
		const table:Record<string,()=>boolean>={
			terminal_window_action_new_tab:()=>this.actionNewTab(),
			terminal_window_action_new_window:()=>this.actionNewWindow(),
			terminal_window_action_open_folder:()=>this.actionOpenFolder(),
			terminal_window_action_undo_close_tab:()=>this.actionUndoCloseTab(),
			terminal_window_action_detach_tab:()=>this.actionDetachTab(),
			terminal_window_action_close_tab:()=>this.actionCloseTab(),
			terminal_window_action_close_other_tabs:()=>this.actionCloseOtherTabs(),
			terminal_window_action_close_window:()=>this.actionCloseWindow(),
			terminal_window_action_copy:()=>this.actionCopy(),
			terminal_window_action_copy_html:()=>this.actionCopyHtml(),
			terminal_window_action_paste:()=>this.actionPaste(),
			terminal_window_action_paste_selection:()=>this.actionPasteSelection(),
			terminal_window_action_select_all:()=>this.actionSelectAll(),
			terminal_window_action_copy_input:()=>this.actionCopyInput(),
			terminal_window_action_prefs:()=>this.actionPrefs(),
			terminal_window_action_zoom_in:()=>this.actionZoomIn(),
			terminal_window_action_zoom_out:()=>this.actionZoomOut(),
			terminal_window_action_zoom_reset:()=>this.actionZoomReset(),
			terminal_window_action_set_title:()=>this.actionSetTitle(),
			terminal_window_action_set_title_color:()=>this.actionSetTitleColor(),
			terminal_window_action_search:()=>this.actionSearch(),
			terminal_window_action_search_next:()=>this.actionSearchNext(),
			terminal_window_action_search_prev:()=>this.actionSearchPrev(),
			terminal_window_action_save_contents:()=>this.actionSaveContents(),
			terminal_window_action_reset:()=>this.actionReset(),
			terminal_window_action_reset_and_clear:()=>this.actionResetAndClear(),
			terminal_window_action_prev_tab:()=>this.actionPrevTab(),
			terminal_window_action_next_tab:()=>this.actionNextTab(),
			terminal_window_action_last_active_tab:()=>this.actionLastActiveTab(),
			terminal_window_action_move_tab_left:()=>this.actionMoveTabLeft(),
			terminal_window_action_move_tab_right:()=>this.actionMoveTabRight(),
			terminal_window_action_contents:()=>this.actionContents(),
			terminal_window_action_about:()=>this.actionAbout(),
			terminal_window_action_toggle_menubar:()=>this.actionToggleMenubar(),
			terminal_window_action_show_menubar:()=>this.actionShowMenubar(),
			terminal_window_action_toggle_toolbar:()=>this.actionToggleToolbar(),
			terminal_window_action_toggle_borders:()=>this.actionToggleBorders(),
			terminal_window_action_fullscreen:()=>this.actionFullscreen(),
			terminal_window_action_readonly:()=>this.actionReadonly(),
			terminal_window_action_scroll_on_output:()=>this.actionScrollOnOutput(),
			terminal_window_action_do_nothing:()=>this.actionDoNothing(),
		};
		const run=callback?table[callback]:undefined;
		if(!run)return false;
		try{return run();}catch(error){report(error);return true;}
	}

	// TerminalWindowDropdown (window-dropdown.view.ts) overrides these
	dropdownUpdateGeometry():void{}
	dropdownIgnoreNextFocusOutEvent():void{}
	dropdownGetSize(screen:TerminalScreen):{columns:number;rows:number}{return screen.getSize();}
	dropdownToggle(_startupId:string|null,_reuse:boolean):void{throw Error('terminal_window_dropdown_toggle needs TerminalWindowDropdown (window-dropdown.view.ts)');}

	// xfce_dialog_show_help (window, "terminal", page, NULL)
	private showHelp(page:string|null):Promise<void>{
		return xfceDialogShowHelp(this,this.gtkWindow,'terminal',page,null,this.locale,uri=>this.openUri(uri),this.dialogHost().helpAutoOnline);
	}
	// gtk_show_uri_on_window / xdg-open through the worker
	openUri(uri:string):Promise<void>{return this.shared.host.openUri(uri);}

	pages():TerminalScreen[]{return this.notebook.getChildren() as TerminalScreen[];}

	// screen-open: terminal_screen_new and terminal_window_add (the worker
	// launches the child on the first screen-size). A position >= 0 comes
	// only from undo-close-tab (TabRestore.position).
	screenOpen(open:ScreenOpen):void{
		const screen=new TerminalScreen(open,open.columns,open.rows,this.shared.host);
		this.shared.screens.set(screen.screenId,screen);
		screen.connect('destroy',()=>{
			if(this.shared.screens.get(screen.screenId)!==screen)return;
			this.shared.screens.delete(screen.screenId);this.shared.owners.delete(screen.screenId);
		});
		if(open.position<0){this.add(screen);return;}
		// terminal_window_action_undo_close_tab after terminal_window_add
		const current=this.restoreCurrent.shift()??null;
		this.add(screen);
		if(open.colorTitle!==null)screen.setCustomTitleColor(open.colorTitle);
		this.notebook.reorderChild(screen,open.position);
		if(!open.active&&current&&this.pages().includes(current))this.notebook.setCurrentPage(this.notebook.pageNum(current));
	}
	// window-show: the end of terminal_app_open_window
	windowShow(p:WorkerToView['window-show']):void{
		this.gtkWindow.element.hidden=false;
		this.watchFrameActive();
		this.setGridSize(p.columns,p.rows);
		this.active?.forceResizeWindow(this,p.columns,p.rows);
		const frame=this.ctx.root.closest('.vo-window') as HTMLElement|null;
		if(frame){
			requestAnimationFrame(()=>{
				if(this.destroyed)return;
				frame.style.visibility='';
				this.focusActiveIfReady(frame);
			});
		}
		if(p.x!==null||p.y!==null){
			const monitors=this.ctx.display?.monitors()??[];
			const screenWidth=Math.max(0,...monitors.map(m=>m.x+m.width)),screenHeight=Math.max(0,...monitors.map(m=>m.y+m.height));
			const r=this.gtkWindow.element.getBoundingClientRect();
			let x=p.x??0,y=p.y??0,gravity='north-west';
			if(p.xNegative){x=screenWidth-r.width+x;gravity='north-east';}
			if(p.yNegative){y=screenHeight-r.height+y;gravity=p.xNegative?'south-east':'south-west';}
			this.gtkWindow.setProperty('gravity',gravity);
			this.gtkWindow.move(x,y);
		}
		if(p.present)this.present();
		this.shown=true;
		this.mapEvent();
	}
	// window-adopt-screen: terminal_app_new_window_with_terminal; the same
	// TerminalScreen object leaves its old notebook
	adoptScreen(p:WorkerToView['window-adopt-screen']):void{
		const screen=this.shared.screens.get(p.screenId);
		if(!screen)throw Error('window-adopt-screen: unknown screen '+p.screenId);
		for(const w of this.shared.windows.values())if(w!==this&&w.pages().includes(screen))w.notebook.detachTab(screen);
		if(p.x>-1&&p.y>-1)this.gtkWindow.move(p.x,p.y);
		screen.hide();
		this.add(screen);
		screen.forceResizeWindow(this,p.columns,p.rows);
	}
	// window-present (gtk_window_present for a reused window)
	present():void{this.gtkWindow.present();}

	// gtk_widget_destroy (window): the notebook takes its screens with it
	destroy():void{
		if(this.destroyed)return;
		this.destroyed=true;
		this.listeners.abort();
		for(const release of this.releasers.splice(0))release();
		this.titlePopover?.destroy();this.titlePopover=null;
		// terminal_window_finalize destroys the preferences dialog; the search
		// dialog is destroy-with-parent
		this.preferencesDialog?.destroy();
		this.releaseSearch?.();this.releaseSearch=undefined;this.searchDialog?.destroy();
		for(const m of this.menubarMenus)m.menu.destroy();
		this.gtkWindow.destroy();
		this.shared.windows.delete(this.windowId);
		this.send('window-closed',{windowId:this.windowId});
		this.ctx.requestClose();
	}
	isDestroyed():boolean{return this.destroyed;}
}

const report=(error:unknown)=>console.error('Terminal window:',error);
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error);
const escapeMarkup=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]!);
// views of one port instance have ids '<instance>' and '<instance>#<key>'
export function instanceKey(ctx:Pick<ViewContext,'id'>):string{return ctx.id.split('#')[0];}
const sharedByInstance=new Map<string,TerminalViewShared>();

// One window view; createTerminalView (terminal.view.ts) returns this.
export function createTerminalWindowView(ctx:ViewContext,deps:TerminalWindowDeps):ViewProgram{
	const key=instanceKey(ctx);
	let shared=sharedByInstance.get(key);
	if(!shared){shared=new TerminalViewShared(key);sharedByInstance.set(key,shared);}
	shared.addView(ctx);
	const s=shared;
	let window:TerminalWindow|undefined,disposed=false,prefsDialog:(()=>void)|undefined;
	const forWindow=(id:WindowId)=>{const w=s.windows.get(id)??window;if(!w)throw Error('No terminal window '+id);return w;};
	return {
		receive(message:ProgramMessage){
			if(disposed)return;
			const payload=message.payload as never;
			switch(message.type){
				case 'preferences':case 'preference-changed':s.receivePreferences(message);break;
				// gtk_accel_map_load of the worker's map
				case 'accels':s.accelMap.load((payload as WorkerToView['accels']).map);break;
				case 'window-open':{
					const open=payload as WindowOpen;
					if(window)throw Error('Terminal view already has window '+window.windowId);
					if(open.dropDown){
						if(!deps.createDropdownWindow)throw Error('TerminalWindowDropdown is not joined (window-dropdown.view.ts)');
						window=deps.createDropdownWindow(ctx,s,deps,open);
					}else window=new TerminalWindow(ctx,s,deps,open);
					break;
				}
				case 'window-present':forWindow((payload as WorkerToView['window-present']).windowId).present();break;
				case 'window-scrollbar':{const p=payload as WorkerToView['window-scrollbar'];forWindow(p.windowId).setScrollbarVisibility(p.visibility);break;}
				case 'window-current-page':{const p=payload as WorkerToView['window-current-page'];forWindow(p.windowId).notebook.setCurrentPage(p.page);break;}
				case 'window-show':{const p=payload as WorkerToView['window-show'];forWindow(p.windowId).windowShow(p);break;}
				case 'window-adopt-screen':{const p=payload as WorkerToView['window-adopt-screen'];forWindow(p.windowId).adoptScreen(p);break;}
				case 'window-dropdown-toggle':{const p=payload as WorkerToView['window-dropdown-toggle'];forWindow(p.windowId).dropdownToggle(p.startupId,p.reuse);break;}
				case 'screen-open':{const p=payload as ScreenOpen;forWindow(p.windowId).screenOpen(p);break;}
				case 'reply':s.reply(message);break;
				case 'system-monospace-font':s.systemMonospaceFont=(payload as WorkerToView['system-monospace-font']).value;break;
				// main () --preferences: the dialog alone in this view
				case 'preferences-dialog-open':{
					const p=payload as WorkerToView['preferences-dialog-open'];
					if(p.env)s.env=p.env;
					const host=s.dialogHost(ctx,s.env);
					const dialog=terminalPreferencesDialogNew(host,p.showDropDown,p.dropDown);
					prefsDialog=()=>dialog.destroy();
					// main () quits with the dialog (gtk_main_quit on destroy)
					dialog.connect('destroy',()=>{prefsDialog=undefined;ctx.requestClose();});
					dialog.presentFor(host);
					break;
				}
				default:{
					// screen-* messages: by screenId, wherever the tab is now
					const id=(payload as {screenId?:number}|undefined)?.screenId;
					if(typeof id==='number')s.screens.get(id)?.receive(message as never);
				}
			}
		},
		// GTK delete-event from the WM close button: TRUE keeps the window
		deleteEvent(){
			if(disposed)return false;
			return window?window.deleteEvent():false;
		},
		dispose(){
			if(disposed)return;
			disposed=true;
			prefsDialog?.();
			window?.destroy();
			s.removeView(ctx);
			if(s.viewCount===0){s.dispose();sharedByInstance.delete(key);}
		},
	};
}
