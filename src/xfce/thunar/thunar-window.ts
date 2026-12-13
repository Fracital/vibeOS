// Thunar 4.21.7 c5787ce8, thunar/thunar-window.c (init, location bar,
// history, pane and preference binding). GPL-2.0-or-later; see THUNAR.LICENSE.
// Shared resource pool and per-tab views. Split view, search, job actions,
// device monitor, application ownership and window placement remain pending.
import { createStandardViewResources, createStandardViewSession, isThunarViewType, type ThunarViewType, type StandardViewSession, type StandardViewState } from './thunar-standard-view';
import { ThunarShortcutsModel, type GoogleDriveShortcutState, type GVfsShortcutMount } from './thunar-shortcuts-model';
import { DragAction, fileLocation, localLocation, GioError, type ThunarFile } from './thunar-file';
import { createFiles, childPath, makeDirectories, renameFile, type ExclusiveTreeOperations } from './thunar-io-jobs';
import { nextNewFileNameRaw, filenameExtension } from './thunar-util';
import {associationSource,fileListGetApplications,getDefaultHandler,launchDefaultHandler,type AppInfo} from './thunar-file-applications';
import { updateUserSpecialDir } from './thunar-special-dirs';
import { ThunarClipboardManager } from './thunar-clipboard-manager';
import { ThunarPathEntry, pathEntryText } from './thunar-path-entry';
import { isHistoryMenuRequest,type HistoryLists } from './thunar-history';
import { activateLocation } from './thunar-location-entry';
import { ThunarLocationButtonsModel, type LocationButtonRow } from './thunar-location-buttons';
import { copyInto, copyTo, linkInto, moveInto, type ConflictResponse } from './thunar-transfer-job';
import type { DropFilesPayload } from './thunar-dnd';
import { ThunarWindowTabs, tabTitle, type TabTitle, type TabBehavior } from './thunar-window-tabs';
import { csdWindowIcons } from './thunar-window-csd';
import { ThunarPreferencesDialogs, processAccelMap } from './thunar-preferences-dialog';
import type { CloneValue, WorkerContext, WorkerProgram, ProgramMessage } from '../../vgtk/shell';
import type { IconSurfaceSpec } from '../../vgtk/platform/types';
import { ThunarPropertiesDialogs, propertiesDialogServices } from './thunar-properties-dialog';
import { ThunarChooserDialogs, chooserDialogServices } from './thunar-chooser-dialog';
import { ThunarRenamerDialogs, renamerFileRename } from './thunar-renamer-dialog';
import { listGuestDirectory } from '../../vgtk/platform/choosers';
import { createExecutePolicy, executeThunarFile } from './thunar-launcher';
import { columns } from './thunar-enum-types';
import type { ThunarColumn } from './thunar-enum-types';
import { notebookTabMenu, toolbarMenu, statusbarMenu, statusBarInfoToggleBit, notPortedActions, THUNAR_UCA_ACTION_ID_PREFIX, TWP_SET_WALLPAPER, type MenuItem, type MenuNode, type ShortcutGroup } from './thunar-menu';
import { buildStandardViewMenu, buildLocationButtonMenu, buildShortcutMenu, shortcutsVisibilityMenu, resolveMenuIcons, menuNodeAt, type ContextMenuServices, type ContextMenuTarget } from './thunar-context-menus';
export interface NewWindowState {history:HistoryLists;firstVisible:string|null}
/** clientDecorated: misc-use-csd as thunar_window_init read it; the host
 * maps the window with a GtkHeaderBar titlebar when it is set. */
export interface ThunarWindowProgram extends WorkerProgram {readonly clientDecorated?:boolean}
export interface WindowTabsState {pages:{id:number;title:TabTitle}[];activeId:number|null;showTabs:boolean}
export interface WindowSettings {
	menubar:boolean;statusbar:boolean;showHidden:boolean;separator:number;
	toolbar:string;smallIcons:boolean;shortcutIconSize:number;icons:Record<string,string>;toolbarIconSurfaces:Record<string,IconSurfaceSpec>;toolbarIconSymbolic:Record<string,boolean>;locationIcon:string;locationStyle:string;locationButtons:LocationButtonRow[];
}
const toolbarIcons:Record<string,string>={
	'close-tab':'window-close-symbolic','path-left':'pan-start','path-right':'pan-end','path-edit':'document-edit',
	back:'go-previous',forward:'go-next','open-parent':'go-up','open-home':'go-home',
	search:'system-search',reload:'view-refresh','new-tab':'tab-new','new-window':'window-new',
	'zoom-out':'zoom-out','zoom-in':'zoom-in','zoom-reset':'zoom-original',
	'show-hidden':'view-hidden','view-as-icons':'view-grid','view-as-detailed-list':'view-list',
	'view-as-compact-list':'view-list','view-switcher':'view-grid','about':'org.xfce.thunar',
};
// thunar_window_view_type_for_directory: a valid directory metadata
// value wins only when enabled; otherwise the persisted last view wins.
export function viewTypeForDirectory(directory:Pick<ThunarFile,'getMetadataSetting'>|null,directorySpecific:boolean,lastView:unknown):ThunarViewType{
	const saved=directorySpecific?directory?.getMetadataSetting('thunar-view-type'):null;
	return isThunarViewType(saved)?saved:isThunarViewType(lastView)?lastView:'ThunarIconView';
}
// thunar_window_update_title: choose the GFile parse name or display name,
// and add the application suffix only for the two corresponding enum modes.
export function windowTitle(state:Pick<StandardViewState,'directory'|'displayName'|'fullParsedPath'>,style:string):string{
	if(!state.directory)return 'Thunar';
	const full=style==='THUNAR_WINDOW_TITLE_STYLE_FULL_PATH_WITH_THUNAR_SUFFIX'||style==='THUNAR_WINDOW_TITLE_STYLE_FULL_PATH_WITHOUT_THUNAR_SUFFIX';
	const without=style==='THUNAR_WINDOW_TITLE_STYLE_FOLDER_NAME_WITHOUT_THUNAR_SUFFIX'||style==='THUNAR_WINDOW_TITLE_STYLE_FULL_PATH_WITHOUT_THUNAR_SUFFIX';
	const name=full?state.fullParsedPath:state.displayName;
	return without?name:`${name} - Thunar`;
}
export async function createThunarWindowWorker(rawContext:WorkerContext,setTitle?:(title:string)=>void|Promise<void>,openNewWindow?:(uri:string,state?:NewWindowState)=>Promise<void>,setIcon?:(icon:string)=>void|Promise<void>):Promise<ThunarWindowProgram>{
	type LiveDiskVolume={type:string;filesystemId:string;totalBytes:number;freeBytes:number;availableBytes:number;usedBytes:number;mountPoint:string;maxNameLength?:number;capacityScope?:'origin'|'mount'|'shared-kernel'};
	let liveDiskVolumes:LiveDiskVolume[]=[];
	const findLiveVolume=(absPath:string):LiveDiskVolume|null=>{
		const cleaned=absPath.replace(/\/+/g,'/');
		const target=cleaned.length>1?cleaned.replace(/\/+$/,''):cleaned;
		let best:LiveDiskVolume|null=null;
		let bestLen=-1;
		for(const vol of liveDiskVolumes){
			const mp=vol.mountPoint;
			const matches=mp==='/'?target.startsWith('/'):target===mp||target.startsWith(mp+'/');
			if(matches&&mp.length>bestLen){best=vol;bestLen=mp.length}
		}
		return best;
	};
	const baseFs=rawContext.services.fs;
	const wrappedFs=new Proxy(baseFs,{
		get(target,prop,receiver){
			if(prop==='statfs'){
				if(typeof target.statfs!=='function'&&liveDiskVolumes.length===0)return undefined;
				return async(path:string)=>{
					const live=findLiveVolume(path);
					if(live){
						return {
							type:live.type,
							filesystemId:live.filesystemId,
							totalBytes:live.totalBytes,
							freeBytes:live.freeBytes,
							availableBytes:live.availableBytes,
							usedBytes:live.usedBytes,
							maxNameLength:live.maxNameLength??255,
							capacityScope:live.capacityScope,
						};
					}
					if(typeof target.statfs==='function')return target.statfs.call(target,path);
					return {type:'unknown',filesystemId:'unknown',totalBytes:null,freeBytes:null,availableBytes:null,maxNameLength:255};
				};
			}
			const value=Reflect.get(target,prop,receiver);
			return typeof value==='function'?value.bind(target):value;
		},
	});
	const context:WorkerContext={...rawContext,services:{...rawContext.services,fs:wrappedFs}};
	const resources=await createStandardViewResources(context);
	const {preferences:prefs,files,metadata,home,scale}=resources;
	// thunar_window_init reads misc-use-csd once: only new windows follow it
	const clientDecorated=prefs.getProperty<boolean>('misc-use-csd')===true;
	type TabSession={session:StandardViewSession;snapshot:()=>StandardViewState;getCurrentDirectory:StandardViewSession['view']['getCurrentDirectory'];dispose:()=>void};
	let session:StandardViewSession,view:StandardViewSession['view'];
	let sessionSerial=0;
	const tabs=new ThunarWindowTabs<TabSession>(current=>{
		if(!current){context.send('close-window');return}
		session=current.session;view=session.view;
		pathGeneration++;visiblePathButtons=undefined;patternRequest=undefined;createRequest=undefined;
		clearRenameRequest();
		publishTabs();const id=activeId();if(id!==null)sendState(id,view.snapshot());context.send('focus-current-view');void publish();void publishActions();
	});
	const activeId=()=>tabs.getPages()[tabs.getCurrentPage()]?.id??null;
	const tabIsOpen=(candidate:StandardViewSession['view'])=>tabs.getPages().some(page=>page.view.session.view===candidate);
	const publishTabs=()=>{
		const full=prefs.getProperty<boolean>('misc-full-path-in-tab-title');
		const payload:WindowTabsState={pages:tabs.getPages().map(page=>({id:page.id,title:tabTitle(page.view.snapshot(),full)})),activeId:activeId(),showTabs:tabs.showTabs(prefs.getProperty('misc-always-show-tabs'))};
		context.send('tabs',payload as unknown as CloneValue);
	};
	let sentTitle:string|undefined,sentIcon:string|undefined;
	const updateTitle=(state:StandardViewState)=>{
		if(!setTitle||!state.directory)return;
		const title=windowTitle(state,prefs.getProperty<string>('misc-window-title-style'));
		if(title===sentTitle)return;
		sentTitle=title;
		void (async()=>{try{await setTitle(title)}catch(error){
			if(sentTitle===title)sentTitle=undefined;
			if(!disposed)context.send('error',error instanceof Error?error.message:String(error));
		}})();
	};
	// thunar_window_update_window_icon: match the window icon to the active directory's icon
	const updateWindowIcon=(icon:string|undefined)=>{
		if(!setIcon||!icon||icon===sentIcon)return;
		sentIcon=icon;
		void (async()=>{try{await setIcon(icon)}catch{if(sentIcon===icon)sentIcon=undefined;}})();
	};
	const sendState=(id:number,state:StandardViewState)=>{
		context.send('tab-state',{id,state} as unknown as CloneValue);
		if(id===activeId())updateTitle(state);
	};
	const addTab=async(uri:string,behavior:TabBehavior)=>{
		const previous=tabs.getActiveView()?.session.view;
		let id:number|undefined;
		const child=await createStandardViewSession({...context,id:context.id+':tab:'+ ++sessionSerial,send(type,payload){
			if(disposed||id===undefined||!tabs.getPages().some(page=>page.id===id))return;
			if(type==='state'){publishTabs();sendState(id,payload as unknown as StandardViewState);if(id===activeId())void publishActions()}
			else if(id===activeId())context.send(type,payload);
		}},resources);
		const target=child.view;
		try{
			if(previous)target.history.inherit(previous.history);
			target.setViewType(viewTypeForDirectory(null,false,prefs.getProperty('last-view')));
			target.connect('notify::current-directory',()=>{
				const dir=target.getCurrentDirectory();
				if(dir)target.setViewType(viewTypeForDirectory(dir,prefs.getProperty<boolean>('misc-directory-specific-settings'),prefs.getProperty('last-view')));
				if(id===activeId())void publish();
			});
			await target.navigate(uri);
			if(disposed||!target.getCurrentDirectory()?.isDirectory()){child.dispose();return}
			const page=tabs.insertAfterCurrent({session:child,snapshot:()=>target.snapshot(),getCurrentDirectory:()=>target.getCurrentDirectory(),dispose:()=>child.dispose()},behavior,prefs.getProperty('misc-switch-to-new-tab'));
			id=page.id;publishTabs();sendState(id,target.snapshot());
			if(id===activeId()){void publish();void publishActions();context.send('focus-current-view')}
		}catch(error){child.dispose();throw error}
	};
	const {services}=context;
	const transferFS:typeof services.fs&ExclusiveTreeOperations=services.fs;
	const pathEntry=new ThunarPathEntry(services.fs,files,services.env,async file=>{
		if(file)return await metadata.icon(file,16,scale()).catch(()=>undefined)??'';
		const symbolic=prefs.getProperty<boolean>('misc-symbolic-icons-in-toolbar');
		return (await services.icons.lookup(symbolic?'dialog-error-symbolic':'dialog-error',16,scale()).catch(()=>undefined))?.url??'';
	});
	let desktop=(await metadata.getSpecialDirs()).get('DESKTOP')??null;
	const pathButtons=new ThunarLocationButtonsModel(files,home,async file=>{
		const name=file.path==='/'?'drive-harddisk':file.isHome(home)?'user-home':desktop!==null&&file.isDesktop(desktop)?'user-desktop':null;
		if(name&&prefs.getProperty<boolean>('misc-symbolic-icons-in-toolbar')){
			const icon=await services.icons.lookup(name+'-symbolic',16,scale(),{symbolic:true}).catch(()=>undefined);
			if(icon)return icon.url;
		}
		return await metadata.icon(file,16,scale()).catch(()=>undefined)??'';
	},desktop);
	let visiblePathButtons:ReadonlySet<string>|undefined;
	let pathGeneration=0;
	let generation=0,disposed=false;
	const sharedClipboard=services.fileClipboard;
	const clipboard=sharedClipboard?new ThunarClipboardManager(sharedClipboard,services.fs):undefined;
	let job:AbortController|undefined;
	let conflict:{id:number;resolve:(response:ConflictResponse)=>void}|undefined;
	let patternRequest:{id:number;directory:string|null}|undefined;
	let renameRequest:{id:number;directory:string;file:ThunarFile;uri:string;destroySignal:number;token?:number}|undefined;
	// an application request (D-Bus RenameFile, CreateFile) waits for its dialog, as gtk_dialog_run does
	const appDone=(token:number|undefined)=>{if(token!==undefined)context.send('app-request-done',{token})};
	const clearRenameRequest=()=>{const current=renameRequest;renameRequest=undefined;if(current){current.file.disconnect(current.destroySignal);appDone(current.token)}return current};
	let openWithRequest:{id:number;tab:number|null;uris:string[];apps:AppInfo[]}|undefined;
	let openFoldersRequest:{id:number;uris:string[]}|undefined;
	let requestId=0,createRequest:{id:number;directory:string;folder:boolean;token?:number}|undefined;
	let actionGeneration=0;
	const publishActions=async()=>{
		const id=++actionGeneration;
		const dir=view?.getCurrentDirectory();
		if(!view||disposed)return;
		const writable=dir?.path!==null&&dir?.isWritable()===true;
		const canPaste=!!clipboard&&await clipboard.getCanPaste().catch(()=>false);
		const canPasteAsLink=!!clipboard&&await clipboard.getCanPasteAsLink().catch(()=>false);
		if(disposed||id!==actionGeneration)return;
		const selected=view.getSelectedFiles();
		const copy=!!clipboard&&selected.length>0&&!job;
		// THUNAR_ACTION_MANAGER_ACTION_RENAME: one file opens the rename
		// dialog, several the bulk renamer
		const rename=!!transferFS.renameNoReplace&&writable&&!job&&(selected.length>1||selected.length===1&&view.model.getFiles().some(file=>file.uri===selected[0]&&file.path!==null&&file.getInfo()?.canRename!==false));
		context.send('file-actions',{create:!!services.fs.createExclusive&&writable&&!job,folder:!!transferFS.mkdirExclusive&&writable&&!job,rename,copy,cut:copy&&!!transferFS.renameNoReplace,paste:writable&&canPaste&&!job,pasteLink:writable&&canPasteAsLink&&!job});
	};
	const stopClipboard=clipboard?.subscribe(()=>void publishActions());
	// thunar_window_action_preferences and the D-Bus DisplayPreferencesDialog
	const preferencesDialogs=new ThunarPreferencesDialogs({preferences:prefs,send:(type,payload)=>{if(!disposed)context.send(type,payload)},launcher:services.launcher,fs:services.fs,env:services.env,accelMap:processAccelMap(services),appDone});
	const startJob=(directory:string,operation:(signal:AbortSignal,completed:(path:string)=>void)=>Promise<unknown>)=>{
		if(job||disposed)return;
		const origin=view,controller=new AbortController(),created:string[]=[];
		job=controller;void publishActions();
		void (async()=>{
			try{await operation(controller.signal,path=>created.push(path))}
			catch(error){if(!disposed)context.send('operation-error',error instanceof Error?error.message:String(error))}
			finally{
				if(job===controller)job=undefined;
				if(!disposed&&created.length&&tabIsOpen(origin)&&origin.getCurrentDirectory()?.path===directory){
					await origin.reload();
					if(!disposed&&tabIsOpen(origin)&&origin.getCurrentDirectory()?.path===directory)origin.setSelectedFiles(created.map(path=>localLocation(path).uri));
				}
				if(!disposed)void publishActions();
			}
		})().catch(error=>{if(!disposed)context.send('error',String(error))});
	};
	const askConflict=(source:string,destination:string):Promise<ConflictResponse>=>{
		if(disposed)return Promise.resolve('cancel');
		return new Promise(resolve=>{
			const id=++requestId;conflict={id,resolve};
			context.send('copy-conflict',{id,source,destination});
		});
	};

	// thunar_show_chooser_dialog for the Open With entries, the D-Bus method
	// and the properties dialog's "Other Application..."
	const chooserDialogs=new ThunarChooserDialogs(chooserDialogServices(context,resources),(type,payload)=>{if(!disposed)context.send(type,payload)});
	// thunar_action_manager_open_files: a file without a default handler
	// shows the chooser with the default check button set, and stops
	resources.chooserForFile=async file=>{
		const service=(services as {appInfo?:unknown}).appInfo;
		if(!service||disposed)return false;
		if(await getDefaultHandler(file,associationSource(service as never),{contentType:f=>metadata.contentType(f),contentTypeEquals:(a,b)=>metadata.contentTypeEquals(a,b)})!==null)return false;
		await chooserDialogs.open(file,true,true,true);
		return true;
	};
	const propertiesDialogs=new ThunarPropertiesDialogs({...propertiesDialogServices(context,resources),chooserDialog:file=>chooserDialogs.run(file)},(type,payload)=>{if(!disposed)context.send(type,payload)});
	// thunar_show_renamer_dialog: Edit > Rename with several files and the
	// application's BulkRename through this window
	const renamerDialogs=new ThunarRenamerDialogs({
		files,preferences:prefs,icons:services.icons,scale,env:services.env,
		rc:{
			async readFile(path){try{return new TextDecoder().decode(await services.fs.readFile(path))}catch{return undefined}},
			async writeFileAtomic(path,text){await services.fs.writeFileAtomic(path,new TextEncoder().encode(text))},
			async mkdir(path){await services.fs.mkdir(path,true)},
		},
		fileIcon:file=>metadata.icon(file,16,scale()),
		rename:(file,name)=>{
			const xdgName=file.isDirectory()?metadata.getXdgName(file):undefined;
			return renamerFileRename(files,file,name,xdgName?async(_oldPath,newPath)=>{
				await updateUserSpecialDir(services.launcher,xdgName,newPath,async()=>{desktop=(await metadata.reloadSpecialDirs()).get('DESKTOP')??null;pathButtons.setDesktop(desktop)},message=>console.warn(message));
			}:undefined);
		},
		listFolder:path=>listGuestDirectory(services.fs,path),
		properties:async list=>{await propertiesDialogs.open(list,true)},
		// thunar_action_manager_activate_selected_files with
		// THUNAR_ACTION_MANAGER_OPEN_AS_NEW_WINDOW: folders in new windows,
		// files with their default application
		activate:async list=>{
			const appInfo=(services as {appInfo?:Parameters<typeof launchDefaultHandler>[1]}).appInfo;
			const policy=await createExecutePolicy({env:services.env,prefs,metadata,types:resources.types});
			for(const file of list){
				if(file.isDirectory()){if(openNewWindow)await openNewWindow(file.uri);continue}
				const executable=await files.canExecute(file,policy);
				if(executable.canExecute){
					await executeThunarFile({files,fs:services.fs,env:services.env,launcher:services.launcher,policy},file,null,false,[]);
					continue;
				}
				if(appInfo)await launchDefaultHandler(file,appInfo,{contentType:f=>metadata.contentType(f),contentTypeEquals:(a,b)=>metadata.contentTypeEquals(a,b)});
				else await services.launcher.openUri(file.uri);
			}
		},
		help:{
			async isExecutable(path){try{const info=await services.fs.stat(path);return !info.directory&&(info.executable??((info.mode??0)&0o111)!==0)}catch{return false}},
			async spawn(argv,childEnv){await services.launcher.spawn(argv,{env:childEnv})},
			showUri:uri=>services.launcher.openUri(uri),
		},
	},(type,payload)=>{if(!disposed)context.send(type,payload)});
	const shortcuts=new ThunarShortcutsModel(services.fs,files,metadata,services.icons,prefs,services.env,scale,rows=>context.send('shortcuts',rows as unknown as CloneValue));
	const publish=async()=>{
		const id=++generation,smallIcons=prefs.getProperty<boolean>('misc-small-toolbar-icons');
		const symbolic=prefs.getProperty<boolean>('misc-symbolic-icons-in-toolbar');
		const icons:Record<string,string>={},toolbarIconSurfaces:Record<string,IconSurfaceSpec>={},toolbarIconSymbolic:Record<string,boolean>={};
		await Promise.all(Object.entries(toolbarIcons).map(async([action,name])=>{
			// thunar_window_create_toolbar_item_from_action uses GTK_ICON_SIZE_LARGE_TOOLBAR,
			// not a forced pixel size. Tab and pathbar gadgets retain their own requests.
			const natural=action!=='close-tab'&&!action.startsWith('path-');
			const size=action==='close-tab'||smallIcons||symbolic?16:24;
			const result=await services.icons.lookup(action==='close-tab'?name:symbolic?name+'-symbolic':name,size,scale(),{symbolic:action==='close-tab'||symbolic,...(natural?{natural:true}:{})}).catch(()=>undefined)
				??await services.icons.lookup(name,size,scale(),natural?{natural:true}:undefined).catch(()=>undefined);
			icons[action]=result?.url??'';
			if(natural&&result){if(result.surface)toolbarIconSurfaces[action]=result.surface;toolbarIconSymbolic[action]=result.symbolic}
		}));
		if(clientDecorated)await Promise.all(Object.entries(csdWindowIcons).map(async([key,name])=>{
			icons[key]=(await services.icons.lookup(name,16,scale(),{symbolic:true}).catch(()=>undefined))?.url??'';
		}));
		const directory=view?.getCurrentDirectory()??null,locationIcon=directory?await metadata.icon(directory,16,scale()).catch(()=>undefined):undefined;
		const locationStyle=prefs.getProperty<string>('last-location-bar');
		if(disposed||id!==generation)return;
		updateWindowIcon(locationIcon);
		const locationButtons=locationStyle==='ThunarLocationButtons'?await pathButtons.setCurrentDirectory(directory,visiblePathButtons):(pathButtons.clear(),[]);
		if(disposed||id!==generation)return;
		const state:WindowSettings={menubar:prefs.getProperty('last-menubar-visible'),statusbar:prefs.getProperty('last-statusbar-visible'),showHidden:prefs.getProperty('last-show-hidden'),separator:prefs.getProperty('last-separator-position'),toolbar:prefs.getProperty('last-toolbar-items'),smallIcons,shortcutIconSize:Number(prefs.getProperty<string>('shortcuts-icon-size').split('_').pop())||24,icons,toolbarIconSurfaces,toolbarIconSymbolic,locationIcon:locationIcon??'',locationStyle,locationButtons};
		context.send('window-settings',state as unknown as CloneValue);
	};
	const prefSignals=['last-menubar-visible','last-statusbar-visible','last-show-hidden','last-separator-position','last-toolbar-items','last-location-bar','misc-small-toolbar-icons','misc-symbolic-icons-in-toolbar','shortcuts-icon-size'].map(name=>prefs.connect('notify::'+name,()=>void publish()));
	const tabPrefSignals=['misc-always-show-tabs','misc-full-path-in-tab-title'].map(name=>prefs.connect('notify::'+name,publishTabs));
	tabPrefSignals.push(prefs.connect('notify::misc-window-title-style',()=>{const active=tabs.getActiveView();if(active)updateTitle(active.snapshot())}));
	const stopIcons=services.icons.subscribe(()=>{void publish();void shortcuts.reload()});
	const stopScale=services.display.subscribe(()=>{void publish();void shortcuts.reload()});
	// thunar_action_manager_open_selected_folders: folders only, in the
	// order of the selection, with the preference respected for new tabs.
	const selectedFolders=()=>{
		const uris=view.getSelectedFiles();
		return uris.length&&uris.every(uri=>view.model.getFiles().some(file=>file.uri===uri&&file.isDirectory()))?[...uris]:[];
	};
	const openFolders=async(uris:readonly string[],asTabs:boolean)=>{
		for(const uri of uris){
			if(disposed)return;
			const folder=await files.getForUri(uri);
			if(!folder.isDirectory())continue;
			if(asTabs)await addTab(uri,'follow-preference');
			else if(openNewWindow)await openNewWindow(uri);
		}
	};
	// the context menus: thunar_standard_view_context_menu,
	// thunar_location_buttons_context_menu, thunar_shortcuts_view_context_menu,
	// thunar_window_notebook_popup_menu, thunar_window_toolbar_popup_menu and
	// thunar_statusbar_context_menu; the view asks, the worker builds the
	// item list, the view reports the activated item
	const appInfoService=(services as {appInfo?:ContextMenuServices['appInfo']}).appInfo;
	const menuServices:ContextMenuServices={
		files,metadata,types:resources.types,prefs,fs:services.fs,env:services.env,icons:services.icons,scale,home,appInfo:appInfoService,
		canPaste:async()=>!!clipboard&&await clipboard.getCanPaste(),
	};
	type MenuRecord={serial:number;items:MenuNode[];target:ContextMenuTarget|null;view:StandardViewSession['view']|null};
	let menuRecord:MenuRecord|undefined;
	const sendMenu=async(serial:number,items:MenuNode[],target:ContextMenuTarget|null,menuView:MenuRecord['view'],redirectTooltips:boolean)=>{
		const resolved=await resolveMenuIcons(items,menuServices,target?.applications??[]);
		if(disposed)return;
		menuRecord={serial,items,target,view:menuView};
		context.send('context-menu',{serial,items:resolved,redirect:redirectTooltips} as unknown as CloneValue);
	};
	const zoomProperty=(type:ThunarViewType)=>type==='ThunarIconView'?'last-icon-view-zoom-level':type==='ThunarCompactView'?'last-compact-view-zoom-level':'last-details-view-zoom-level';
	const buildMenu=async(serial:number,data:{kind?:unknown;tab?:unknown;selected?:unknown;uri?:unknown;group?:unknown})=>{
		switch(data.kind){
			case 'view':{
				const page=tabs.getPages().find(page=>page.id===data.tab),target=page?.view.session.view,dir=target?.getCurrentDirectory();
				if(!target||!dir)return;
				// the selection the view shows when the menu was asked for
				const uris=new Set(Array.isArray(data.selected)?data.selected.filter((uri):uri is string=>typeof uri==='string'):[]);
				const selected=target.model.getFiles().filter(file=>uris.has(file.uri));
				const built=await buildStandardViewMenu(menuServices,dir,selected,{sortColumn:target.model.getSortColumn(),sortOrder:target.model.getSortOrder(),viewType:target.getViewType(),zoomLevel:prefs.getProperty<string>(zoomProperty(target.getViewType()))});
				await sendMenu(serial,built.items,built.target,target,true);return;
			}
			case 'location-button':{
				if(typeof data.uri!=='string')return;
				const file=await files.getForUri(data.uri);
				const built=await buildLocationButtonMenu(menuServices,file,view.getCurrentDirectory());
				await sendMenu(serial,built.items,built.target,view,true);return;
			}
			case 'shortcut':{
				if(typeof data.uri!=='string'||typeof data.group!=='string')return;
				const file=await files.getForUri(data.uri);
				const built=await buildShortcutMenu(menuServices,file,data.group as ShortcutGroup);
				await sendMenu(serial,built.items,built.target,view,true);return;
			}
			case 'shortcut-visibility':await sendMenu(serial,shortcutsVisibilityMenu(shortcuts.getAllRows()),null,null,false);return;
			case 'tab':await sendMenu(serial,notebookTabMenu(),null,null,false);return;
			case 'toolbar':await sendMenu(serial,toolbarMenu(prefs.getProperty<boolean>('last-menubar-visible')),null,null,false);return;
			case 'statusbar':await sendMenu(serial,statusbarMenu(prefs.getProperty<number>('misc-status-bar-active-info')),null,null,false);return;
		}
	};
	// the activate (or toggled) handlers of the menu items
	const runMenuAction=async(record:MenuRecord,node:MenuItem)=>{
		const target=record.target,menuView=record.view??view,action=node.action!,arg=node.arg;
		const targetFiles=target?.files??[];
		const missing=(key=action)=>context.send('menu-action-missing',{label:node.label.replace(/_(_?)/g,'$1'),text:notPortedActions[key]??key});
		const sortBy=async(column:unknown)=>{if(typeof column==='string'&&columns.includes(column as ThunarColumn))await menuView.sort(column as ThunarColumn)};
		switch(action){
			// thunar_action_manager_action_open: activate the files, folders
			// change the directory
			case 'open':
				for(const file of targetFiles){
					if(!tabIsOpen(menuView))break;
					if(menuView.model.getFiles().includes(file))await menuView.activate(file.uri);
					else if(file.isDirectory())await menuView.navigate(file.uri);
				}
				return;
			case 'execute':{
				const policy=await createExecutePolicy({env:services.env,prefs,metadata,types:resources.types});
				const workingDir=target?.directory?.path??null;
				for(const file of targetFiles){
					await executeThunarFile({files,fs:services.fs,env:services.env,launcher:services.launcher,policy},file,workingDir,false,[]);
				}
				return;
			}
			case 'open-with-app':{
				const app=target?.applications.find(app=>app.id===arg);
				if(app&&appInfoService&&!await appInfoService.launchAppInfo(app,targetFiles.map(file=>file.uri)))throw new GioError('FAILED','Failed to open selection with '+app.displayName);
				return;
			}
			case 'open-in-new-tab':await openFolders(targetFiles.filter(file=>file.isDirectory()).map(file=>file.uri),true);return;
			case 'open-in-new-window':{
				const uris=targetFiles.filter(file=>file.isDirectory()).map(file=>file.uri);
				if(uris.length>1){const id=++requestId;openFoldersRequest={id,uris};context.send('open-folders-dialog',{id,count:uris.length})}
				else await openFolders(uris,false);
				return;
			}
			case 'open-with-other':case 'set-default-app':
				if(targetFiles.length===1)await chooserDialogs.open(targetFiles[0],true,action==='set-default-app',true);
				return;
			case 'properties':if(targetFiles.length)await propertiesDialogs.open(targetFiles,true);return;
			case 'rename':await program.receive({type:'request-rename'});return;
			case 'cut':await program.receive({type:'cut-files'});return;
			case 'copy':await program.receive({type:'copy-files',payload:targetFiles.map(file=>file.uri)});return;
			case 'paste':await program.receive({type:'paste-files'});return;
			case 'paste-link':await program.receive({type:'paste-link'});return;
			// thunar_action_manager_action_paste_into_folder
			case 'paste-into-folder':{
				const folder=targetFiles[0],directory=folder?.path;
				if(!clipboard||!directory||!folder.isWritable()||job)return;
				startJob(directory,(signal,completed)=>clipboard.pasteFiles(directory,{signal,ask:askConflict,onCopied:(_source,path)=>completed(path)},false));
				return;
			}
			case 'create-folder':await program.receive({type:'request-create-folder',payload:target?.directory?.uri});return;
			case 'create-document':{
				if(arg==null){await program.receive({type:'request-create-file',payload:target?.directory?.uri});return;}
				const directory=target?.directory?.path;
				const templatePath=typeof arg==='string'?(arg.startsWith('file://')?fileLocation(arg).path:arg):null;
				if(!directory||!target?.directory?.isWritable()||!templatePath||job)return;
				startJob(directory,async(signal,completed)=>{
					const names=new Set(await services.fs.readDir(directory));
					const base=templatePath.split('/').pop()||'Untitled';
					const ext=filenameExtension(base);
					const stem=base.slice(0,base.length-ext.length);
					let candidate=base,count=1;
					while(names.has(candidate)){count++;candidate=`${stem} (${count})${ext}`;}
					await copyTo(transferFS,[templatePath],[childPath(directory,candidate)],{signal,ask:askConflict,onCopied:(_source,path)=>completed(path)});
				});
				return;
			}
			// thunar_application_trash_files and _unlink_files run in the
			// application, which owns the confirmation and the job
			case 'move-to-trash':case 'delete':context.send(action==='delete'?'app-unlink-files':'app-trash-files',{uris:targetFiles.map(file=>file.uri)});return;
			case 'zoom-in':await menuView.zoom(1);return;
			case 'zoom-out':await menuView.zoom(-1);return;
			case 'zoom-reset':await menuView.zoom(0);return;
			// thunar_standard_view_set_sort_column toggles the order on the
			// sorted column
			case 'sort-by-name':case 'sort-by-size':case 'sort-by-type':case 'sort-by-mtime':case 'sort-by-dtime':await sortBy(arg);return;
			case 'sort-ascending':if(menuView.model.getSortOrder()==='descending')await sortBy(menuView.model.getSortColumn());return;
			case 'sort-descending':if(menuView.model.getSortOrder()==='ascending')await sortBy(menuView.model.getSortColumn());return;
			case 'sort-folders-first':await prefs.set('misc-folders-first',!prefs.getProperty<boolean>('misc-folders-first'));return;
			case 'sort-hidden-last':await prefs.set('misc-hidden-last',!prefs.getProperty<boolean>('misc-hidden-last'));return;
			case 'new-tab':await program.receive({type:'new-tab'});return;
			case 'switch-previous-tab':await program.receive({type:'previous-tab'});return;
			case 'switch-next-tab':await program.receive({type:'next-tab'});return;
			case 'close-tab':await program.receive({type:'close-tab'});return;
			case 'detach-tab':{
				const dir=view.getCurrentDirectory();
				if(dir?.isDirectory()&&openNewWindow&&tabs.getPages().length>1){
					await openNewWindow(dir.uri,{history:view.history.snapshotLists(),firstVisible:view.getFirstVisibleFile()});
					await program.receive({type:'close-tab'});
				}
				return;
			}
			case 'view-menubar':await program.receive({type:'toggle-menubar'});return;
			case 'statusbar-toggle':
				if(typeof arg==='number')await prefs.set('misc-status-bar-active-info',statusBarInfoToggleBit(prefs.getProperty<number>('misc-status-bar-active-info'),arg));
				return;
			// thunar_shortcuts_view_context_menu_visibility_toggled: the item
			// was active before the toggle, so the row hides
			case 'shortcut-visibility':if(typeof arg==='string')await shortcuts.setHidden(arg,node.active===true);return;
			case 'sendto-shortcuts':
				for(const file of targetFiles)if(file.isDirectory())await shortcuts.addBookmark(file.uri);
				return;
			case 'remove-bookmark':
				for(const file of targetFiles)await shortcuts.removeBookmark(file.uri);
				return;
			case 'duplicate':{
				const directory=target?.directory?.path;
				if(!directory||!target?.directory?.isWritable()||!targetFiles.length||job)return;
				const localFiles=targetFiles.filter((file):file is ThunarFile&{path:string}=>file.path!==null);
				if(!localFiles.length)return;
				startJob(directory,async(signal,completed)=>{
					const names=new Set(await services.fs.readDir(directory));
					const sources:string[]=[],destinations:string[]=[];
					for(const file of localFiles){
						const base=file.getBasename();
						const ext=file.isDirectory()?'':filenameExtension(base);
						const stem=base.slice(0,base.length-ext.length);
						let candidate=stem+' (copy)'+ext,count=1;
						while(names.has(candidate)){count++;candidate=stem+' (copy '+count+')'+ext}
						names.add(candidate);
						sources.push(file.path);
						destinations.push(childPath(directory,candidate));
					}
					await copyTo(transferFS,sources,destinations,{signal,ask:askConflict,onCopied:(_source,path)=>completed(path)});
				});
				return;
			}
			case 'custom-action':{
				if(arg===TWP_SET_WALLPAPER){
					const imagePath=targetFiles[0]?.path;
					if(!imagePath)return;
					const desktopChannel=services.xfconf.channel('xfce4-desktop');
					const props=await desktopChannel.getProperties('/backdrop/screen0').catch(()=>({} as Record<string,unknown>));
					const prefixes=new Set<string>();
					for(const key of Object.keys(props)){
						const match=/^(\/backdrop\/screen0\/monitor[^/]+\/workspace\d+)\//.exec(key);
						if(match)prefixes.add(match[1]);
					}
					if(!prefixes.size){
						prefixes.add('/backdrop/screen0/monitorBroadway-0/workspace0');
						prefixes.add('/backdrop/screen0/monitor0/workspace0');
					}
					for(const prefix of prefixes){
						await desktopChannel.setProperty(prefix+'/last-image',imagePath,'s');
						if(props[prefix+'/image-style']===undefined||props[prefix+'/image-style']===0)
							await desktopChannel.setProperty(prefix+'/image-style',5,'i');
					}
					return;
				}
				if(typeof arg==='string'&&arg.startsWith(THUNAR_UCA_ACTION_ID_PREFIX)){
					const ucaId=arg.slice(THUNAR_UCA_ACTION_ID_PREFIX.length);
					const uca=target?.ucaItems?.find(item=>item.uniqueId===ucaId);
					const isTerminal=uca?/TerminalEmulator|xfce4-terminal/i.test(uca.command)||/terminal/i.test(uca.name):/terminal/i.test(node.label);
					if(isTerminal){
						const folder=targetFiles.length===1&&targetFiles[0].isDirectory()&&targetFiles[0].path?targetFiles[0].path:target?.directory?.path??home;
						await services.launcher.spawn(['xfce4-terminal','--working-directory',folder],{cwd:folder});
						return;
					}
				}
				missing('custom-action');return;
			}
			default:missing();
		}
	};
	let started=false;
	const program:ThunarWindowProgram={
		clientDecorated,
		async receive(message:ProgramMessage){
			try{
				if(message.type==='gdrive-state'){
					const next=message.payload as unknown as GoogleDriveShortcutState;
					if(next&&typeof next.mounted==='boolean'){
						shortcuts.setGoogleDriveState(next);
						if(!next.mounted){
							for(const page of tabs.getPages()){
								const cur=page.view.getCurrentDirectory()?.uri??'';
								if(cur==='file:///mnt/gdrive'||cur.startsWith('file:///mnt/gdrive/')){
									void page.view.navigate(localLocation(home).uri);
								}
							}
						}
					}
					return;
				}
				if(message.type==='disk-volumes'){
					liveDiskVolumes=Array.isArray(message.payload)?(message.payload as unknown as LiveDiskVolume[]):[];
					for(const page of tabs.getPages()){
						page.view.session.view.refreshFreeSpace();
					}
					return;
				}
				if(message.type==='gvfs-mounts'){
					const next=Array.isArray(message.payload)?(message.payload as unknown as GVfsShortcutMount[]):[];
					const mountedPaths=new Set<string>();
					for(const item of next){
						if(!item.mounted)continue;
						mountedPaths.add(localLocation(item.mountPath).uri);
						if(item.friendlyPath)mountedPaths.add(localLocation(item.friendlyPath).uri);
					}
					shortcuts.setGVfsMounts(next);
					for(const page of tabs.getPages()){
						const cur=page.view.getCurrentDirectory()?.uri??'';
						if(cur==='file:///mnt/vm'){
							void page.view.reload();
							continue;
						}
						if(cur.startsWith('file:///run/user/1000/gvfs/')||cur.startsWith('file:///mnt/vm/')){
							const stillMounted=[...mountedPaths].some(base=>cur===base||cur.startsWith(base+'/'));
							if(!stillMounted)void page.view.navigate(localLocation(home).uri);
						}
					}
					return;
				}
				if(message.type!=='window-init'&&!tabs.getActiveView())return;
				if(await propertiesDialogs.receive(message))return;
				if(await chooserDialogs.receive(message))return;
				if(await renamerDialogs.receive(message))return;
				switch(message.type){
					case 'window-init':
						if(started)return;
						started=true;shortcuts.start();
						{
							const preferred=prefs.getProperty<string>('default-view'),last=prefs.getProperty<string>('last-view');
							if(isThunarViewType(preferred)&&preferred!==last)await prefs.set('last-view',preferred);
						}
						await addTab(typeof message.payload==='string'&&message.payload?message.payload:home,'switch');
						await publish();await publishActions();return;
					case 'new-window':{
						const directory=view?.getCurrentDirectory();
						if(directory?.isDirectory()&&openNewWindow)await openNewWindow(directory.uri,{history:view.history.snapshotLists(),firstVisible:view.getFirstVisibleFile()});
						return;
					}
					case 'inherit-new-window':{
						// Only the primary host sends this after the new view has been initialized.
						const data=message.payload as unknown as {directory:string;state:NewWindowState};
						if(view.getCurrentDirectory()?.uri!==data.directory)return;
						view.history.restoreLists(data.state.history);
						if(data.state.firstVisible)view.scrollToFile(data.state.firstVisible,false,true,0.1,0.1);
						return;
					}
					case 'new-tab':{
						const directory=view?.getCurrentDirectory();
						if(directory?.isDirectory())await addTab(directory.uri,'switch');
						return;
					}
					case 'switch-tab':{
						const index=tabs.getPages().findIndex(page=>page.id===message.payload);
						if(index>=0){tabs.setCurrentPage(index);publishTabs();const active=tabs.getPages()[tabs.getCurrentPage()];if(active)sendState(active.id,active.view.snapshot())}
						return;
					}
					case 'close-tab':{
						const id=typeof message.payload==='number'?message.payload:activeId();
						if(id!==null&&tabs.remove(id)){publishTabs();const active=tabs.getPages()[tabs.getCurrentPage()];if(active)sendState(active.id,active.view.snapshot())}
						return;
					}
					case 'reorder-tab':{
						const data=message.payload as {id?:number;position?:number}|undefined;
						if(typeof data?.id==='number'&&typeof data.position==='number'&&tabs.reorder(data.id,data.position))publishTabs();
						return;
					}
					case 'next-tab':case 'previous-tab':{
						if(message.type==='next-tab')tabs.next();else tabs.previous();
						publishTabs();const active=tabs.getPages()[tabs.getCurrentPage()];if(active)sendState(active.id,active.view.snapshot());return;
					}
					case 'tab-event':{
						const data=message.payload as {id?:number;type?:string;payload?:CloneValue}|undefined;
						const page=tabs.getPages().find(page=>page.id===data?.id);
						if(page&&data?.type==='drop-files'){
							const drop=data.payload as DropFilesPayload|undefined;
							if(!drop||!Array.isArray(drop.sources)||!drop.sources.length||typeof drop.targetUri!=='string'||job)return;
							const targetFile=await files.getForUri(drop.targetUri).catch(()=>null);
							if(!targetFile)return;
							const sourceLocations=drop.sources.map(uri=>fileLocation(uri));
							const policy=await createExecutePolicy({env,prefs,metadata,types});
							const offered=DragAction.Copy|DragAction.Move|DragAction.Link;
							const requested=drop.action==='link'?DragAction.Link:drop.action==='copy'?DragAction.Copy:DragAction.Move;
							const decision=await files.acceptsDrop(targetFile,sourceLocations,offered,requested,async()=>(await files.canExecute(targetFile,policy)).canExecute);
							if(!decision.actions)return;
							if(targetFile.isDirectory()&&targetFile.path!==null){
								const targetDir=targetFile.path;
								const chosen=requested&decision.actions?requested:decision.suggested;
								startJob(targetDir,(signal,completed)=>{
									const opts={signal,ask:askConflict,onCopied:(_source:string,path:string)=>completed(path)};
									if(chosen===DragAction.Link)return linkInto(transferFS,drop.sources,targetDir,opts);
									if(chosen===DragAction.Move&&transferFS.renameNoReplace)return moveInto(transferFS,drop.sources,targetDir,opts);
									return copyInto(transferFS,drop.sources,targetDir,opts);
								});
							}else{
								await executeThunarFile({files,fs:services.fs,env,launcher:services.launcher,policy},targetFile,null,false,drop.sources);
							}
							return;
						}
						if(page&&typeof data?.type==='string'&&['open','back','forward','up','reload','activate','selection','select-all','select-none','invert-selection','select-by-pattern','visible-range','scroll-to-file','sort','column-order','show-hidden'].includes(data.type))
							await page.view.session.receive({type:data.type,payload:data.payload});
						return;
					}
					case 'history-menu':case 'history-activate':{
						const request=message.type==='history-menu'?message.payload:(message.payload as {request?:unknown}|undefined)?.request;
						if(isHistoryMenuRequest(request)&&request.tab===activeId()&&request.directory===view.getCurrentDirectory()?.uri)await session.receive(message);
						return;
					}
					case 'open-in-new-tabs':{
						await openFolders(selectedFolders(),true);return;
					}
					case 'open-in-new-windows':{
						const uris=selectedFolders();
						if(uris.length>1){
							const id=++requestId;openFoldersRequest={id,uris};
							context.send('open-folders-dialog',{id,count:uris.length});
						}else await openFolders(uris,false);
						return;
					}
					case 'open-folders-response':{
						const reply=message.payload as {id?:number;accepted?:boolean}|undefined;
						if(!openFoldersRequest||reply?.id!==openFoldersRequest.id)return;
						const request=openFoldersRequest;openFoldersRequest=undefined;
						if(reply.accepted===true)await openFolders(request.uris,false);
						return;
					}
					case 'context-menu-request':{
						const data=message.payload as {serial?:unknown}|undefined;
						if(typeof data?.serial==='number')await buildMenu(data.serial,data as Parameters<typeof buildMenu>[1]);
						return;
					}
					case 'context-menu-activate':{
						const data=message.payload as {serial?:unknown;path?:unknown}|undefined,record=menuRecord;
						if(!record||data?.serial!==record.serial||!Array.isArray(data.path)||!data.path.every(index=>typeof index==='number'))return;
						menuRecord=undefined;
						const node=menuNodeAt(record.items,data.path as number[]);
						if(node&&node.kind!=='separator'&&node.action!==undefined)await runMenuAction(record,node);
						return;
					}
					case 'open-selected':{
						const current=view;for(const uri of current.getSelectedFiles()){if(!tabIsOpen(current))break;await current.activate(uri)}return;
					}
					case 'request-open-with':{
						const service=services.appInfo,id=Number(message.payload),tab=activeId(),current=view,uris=current.getSelectedFiles();
						const selected=current.model.getFiles().filter(f=>uris.includes(f.uri));
						const apps=service&&selected.length&&selected.every(f=>!f.isDirectory())?await fileListGetApplications(selected,associationSource(service),{contentType:f=>metadata.contentType(f),contentTypeEquals:(a,b)=>metadata.contentTypeEquals(a,b)}):[];
						if(disposed||activeId()!==tab||current.getSelectedFiles().join('\0')!==uris.join('\0'))return;
						// single: thunar_action_manager_build_application_submenu adds
						// "Open With Other Application..." and "Set Default Application..."
						openWithRequest={id,tab,uris,apps};context.send('open-with-applications',{id,apps:apps.map(app=>({id:app.id,label:app.displayName})),single:uris.length===1} as unknown as CloneValue);return;
					}
					case 'open-with-other':case 'set-default-app':{
						// thunar_action_manager_action_open_with_other and _set_default_app:
						// one file, a modal dialog transient for the window
						const uris=view.getSelectedFiles();
						const file=uris.length===1?view.model.getFiles().find(f=>f.uri===uris[0]):undefined;
						if(file)await chooserDialogs.open(file,true,message.type==='set-default-app',true);
						return;
					}
					case 'app-chooser-dialog':{
						// thunar_dbus_service_display_app_chooser_dialog and thunar_file_launch:
						// a dialog on the screen, not modal; the caller continues once it is shown
						const data=message.payload as {token?:number;uri?:string;open?:boolean;preselect?:boolean;modal?:boolean}|undefined;
						if(typeof data?.token!=='number')return;
						try{
							const file=typeof data.uri==='string'?await files.getForUri(data.uri):undefined;
							if(file&&!disposed)await chooserDialogs.open(file,data.open===true,data.preselect===true,data.modal===true);
						}finally{appDone(data.token)}
						return;
					}
					case 'open-with-app':{
						const data=message.payload as {id:number;appId:string},request=openWithRequest;openWithRequest=undefined;
						if(!request||request.id!==data.id||request.tab!==activeId()||request.uris.join('\0')!==view.getSelectedFiles().join('\0')||!services.appInfo)return;
						const app=request.apps.find(app=>app.id===data.appId);
						if(app&&!await services.appInfo.launchAppInfo(app,request.uris))throw new GioError('FAILED','Failed to open selection with '+app.displayName);
						return;
					}
					case 'home':await view.navigate(home);return;
					case 'view-type':
						if(isThunarViewType(message.payload)){view.setViewType(message.payload);await prefs.set('last-view',message.payload)}
						return;
					case 'zoom-in':await view.zoom(1);return;
					case 'zoom-out':await view.zoom(-1);return;
					case 'zoom-reset':await view.zoom(0);return;
					case 'path-buttons-visible':
						if(Array.isArray(message.payload)&&message.payload.every(x=>typeof x==='string'))visiblePathButtons=new Set(message.payload as string[]);return;
					case 'location-style':{
						const style=message.payload;
						if(style==='ThunarLocationButtons'||style==='ThunarLocationEntry')await prefs.set('last-location-bar',style===prefs.getProperty('last-location-bar')?'void':style);
						return;
					}
					case 'path-entry-changed':{
						const data=message.payload as {id?:number;text?:string;append?:boolean;tab?:boolean}|undefined;
						if(typeof data?.id!=='number'||typeof data.text!=='string')return;
						const generation=++pathGeneration,directory=view.getCurrentDirectory()?.path??null;
						void pathEntry.changed(data.text,directory).then(result=>{
							if(!disposed&&generation===pathGeneration&&directory===(view.getCurrentDirectory()?.path??null))
								context.send('path-entry-result',{...result,id:data.id!,append:!!data.append,tab:!!data.tab} as unknown as CloneValue);
						}).catch(()=>{});
						return;
					}
					case 'location-activate':{
						if(typeof message.payload!=='string')return;
						pathGeneration++;
						await activateLocation(message.payload,pathEntry,files,view);
						const directory=view.getCurrentDirectory();
						context.send('location-reset',pathEntryText(directory));
						context.send('focus-current-view');return;
					}
					case 'app-rename-file':{
						// thunar_application_rename_file: thunar_dialogs_show_rename_file for any file
						const data=message.payload as {token?:number;uri?:string}|undefined;
						if(typeof data?.token!=='number'||typeof data.uri!=='string')return;
						let file:ThunarFile;
						try{file=await files.getForUri(data.uri);}catch{appDone(data.token);return;}
						const parent=file.path?file.path.slice(0,file.path.lastIndexOf('/'))||'/':null;
						if(!parent){appDone(data.token);return;}
						const id=++requestId,uri=file.uri;
						const icon=await metadata.icon(file,48,scale()).catch(()=>undefined);
						if(disposed){appDone(data.token);return;}
						clearRenameRequest();
						const destroySignal=file.connect('destroy',()=>{if(renameRequest?.id===id){clearRenameRequest();context.send('rename-dismiss',id)}});
						renameRequest={id,directory:parent,file,uri,destroySignal,token:data.token};
						context.send('rename-dialog',{id,name:file.getBasename(),directory:file.isDirectory(),iconUrl:icon??''});return;
					}
					case 'app-create-file':{
						// thunar_application_create_file: thunar_dialogs_show_create in any folder
						const data=message.payload as {token?:number;directory?:string;folder?:boolean;name?:string;title?:string}|undefined;
						if(typeof data?.token!=='number'||typeof data.directory!=='string'||typeof data.name!=='string')return;
						const folder=data.folder===true,id=++requestId;
						const icon=await services.icons.lookup(folder?'folder':'text-x-generic',48,scale()).catch(()=>undefined);
						if(disposed){appDone(data.token);return;}
						if(createRequest)appDone(createRequest.token);
						createRequest={id,directory:data.directory,folder,token:data.token};
						context.send('create-file-dialog',{id,folder,name:data.name,iconUrl:icon?.url??'',...(data.title?{title:data.title}:{})});
						return;
					}
					case 'request-properties':{
						// thunar_action_manager_action_properties: the selection, or
						// the current folder when nothing is selected
						const selected=view.getSelectedFiles(),directory=view.getCurrentDirectory();
						const chosen=selected.map(uri=>view.model.getFiles().find(file=>file.uri===uri)).filter((file):file is ThunarFile=>file!==undefined);
						const list=chosen.length?chosen:directory?[directory]:[];
						if(list.length)await propertiesDialogs.open(list,true);
						return;
					}
					case 'request-properties-uri':{
						if(typeof message.payload==='string'&&message.payload){
							const target=await files.getForUri(message.payload).catch(()=>null);
							if(target&&!disposed)await propertiesDialogs.open([target],true);
						}
						return;
					}
					case 'app-bulk-rename':{
						// thunar_application_bulk_rename: the dialog is shown, not run,
						// so the request ends once it is up
						const data=message.payload as {token?:number;directory?:unknown;uris?:unknown;standalone?:unknown}|undefined;
						if(typeof data?.token!=='number')return;
						try{
							const directory=typeof data.directory==='string'?await files.getForUri(data.directory):null;
							const uris=Array.isArray(data.uris)?data.uris.filter((uri):uri is string=>typeof uri==='string'):[];
							const list=await Promise.all(uris.map(uri=>files.getForUri(uri)));
							if(!disposed)await renamerDialogs.open(directory,list,data.standalone===true);
						}finally{appDone(data.token)}
						return;
					}
					case 'app-properties':{
						// thunar_dbus_service_display_file_properties and
						// _show_item_properties do not run the dialog: the call
						// returns once the dialog is shown
						const data=message.payload as {token?:number;uris?:unknown}|undefined;
						if(typeof data?.token!=='number')return;
						try{
							const uris=Array.isArray(data.uris)?data.uris.filter((uri):uri is string=>typeof uri==='string'):[];
							const list=await Promise.all(uris.map(uri=>files.getForUri(uri)));
							if(list.length&&!disposed)await propertiesDialogs.open(list,false);
						}finally{appDone(data.token)}
						return;
					}
					case 'request-rename':{
						const dir=view.getCurrentDirectory(),selected=view.getSelectedFiles();
						// thunar_action_manager_action_rename: several files go to
						// thunar_show_renamer_dialog (not standalone)
						if(selected.length>1&&dir?.isWritable()){
							const chosen=selected.map(uri=>view.model.getFiles().find(file=>file.uri===uri)).filter((file):file is ThunarFile=>file!==undefined);
							if(chosen.length)await renamerDialogs.open(dir,chosen,false);
							return;
						}
						if(job||!transferFS.renameNoReplace||!dir?.path||!dir.isWritable()||selected.length!==1)return;
						const file=view.model.getFiles().find(item=>item.uri===selected[0]);
						if(!file?.path||file.getInfo()?.canRename===false)return;
						const id=++requestId,uri=file.uri,directory=dir.path;
						const icon=await metadata.icon(file,48,scale()).catch(()=>undefined);
						if(disposed||file.uri!==uri||view.getCurrentDirectory()?.path!==directory)return;
						clearRenameRequest();
						const destroySignal=file.connect('destroy',()=>{if(renameRequest?.id===id){clearRenameRequest();context.send('rename-dismiss',id)}});
						renameRequest={id,directory,file,uri,destroySignal};
						context.send('rename-dialog',{id,name:file.getBasename(),directory:file.isDirectory(),iconUrl:icon??''});return;
					}
					case 'rename-response':{
						const data=message.payload as {id?:number;name?:string}|undefined;
						if(!renameRequest||data?.id!==renameRequest.id)return;
						const request=clearRenameRequest()!;
						if(typeof data.name!=='string'||request.file.uri!==request.uri||request.file.getBasename()===data.name)return;
						const name=data.name;childPath(request.directory,name);
						startJob(request.directory,async(signal,completed)=>{
							const xdgName=request.file.isDirectory()?metadata.getXdgName(request.file):undefined;
							await renameFile(files,request.file,name,signal,undefined,xdgName?async(_oldPath,newPath)=>{
								await updateUserSpecialDir(services.launcher,xdgName,newPath,async()=>{
									desktop=(await metadata.reloadSpecialDirs()).get('DESKTOP')??null;
									pathButtons.setDesktop(desktop);
								},message=>console.warn(message));
							}:undefined);
							// Refresh views only after the file cache has replaced the old
							// GFile identity, as thunar_file_rename does.
							if(xdgName){await shortcuts.reload();for(const page of tabs.getPages())page.view.session.view.requestMetadata();await publish()}
							if(request.file.path!==null)completed(request.file.path);
						});return;
					}
					case 'request-create-folder':
					case 'request-create-file':{
						const folder=message.type==='request-create-folder';
						// a context menu names the action manager's folder (a
						// location button or a shortcut), the menubar the view's
						const named=typeof message.payload==='string';
						const dir=named?await files.getForUri(message.payload as string).catch(()=>null):view.getCurrentDirectory();
						if(job||!(folder?transferFS.mkdirExclusive:services.fs.createExclusive)||!dir?.path||!dir.isWritable())return;
						const directory=dir.path,id=++requestId;
						const names=new Set(await services.fs.readDir(directory));
						if(disposed||!named&&view.getCurrentDirectory()?.path!==directory)return;
						const icon=await services.icons.lookup(folder?'folder':'text-x-generic',48,scale()).catch(()=>undefined);
						if(disposed||!named&&view.getCurrentDirectory()?.path!==directory)return;
						createRequest={id,directory,folder};
						context.send('create-file-dialog',{id,folder,name:nextNewFileNameRaw(names,folder?'New Folder':'New Empty File','new',folder),iconUrl:icon?.url??''});
						return;
					}
					case 'create-file-response':{
						const data=message.payload as {id?:number;name?:string}|undefined;
						if(!createRequest||data?.id!==createRequest.id)return;
						const {directory,folder,token}=createRequest;createRequest=undefined;
						appDone(token);
						if(typeof data?.name!=='string')return;
						const path=childPath(directory,data.name);
						startJob(directory,(signal,completed)=>folder?makeDirectories(transferFS,[path],signal,completed):createFiles(services.fs,[path],undefined,signal,completed));
						return;
					}
					case 'cut-files':
					case 'copy-files':
						// a context menu copies its action manager's files
						if(clipboard&&!job&&(message.type!=='cut-files'||transferFS.renameNoReplace))await clipboard.copyFiles(Array.isArray(message.payload)?(message.payload as string[]):view.getSelectedFiles(),message.type==='cut-files');
						await publishActions();return;
					case 'paste-link':
					case 'paste-files':{
						const dir=view.getCurrentDirectory();
						if(!clipboard||!dir?.path||!dir.isWritable()||job)return;
						const directory=dir.path;
						startJob(directory,(signal,completed)=>clipboard.pasteFiles(directory,{signal,ask:askConflict,onCopied:(_source,path)=>completed(path)},message.type==='paste-link'));
						return;
					}
					case 'copy-conflict-response':{
						const data=message.payload as {id?:number;response?:ConflictResponse}|undefined;
						if(conflict&&data?.id===conflict.id){
							const current=conflict;conflict=undefined;
							current.resolve(data.response==='rename'||data.response==='skip'?data.response:'cancel');
						}
						return;
					}
					case 'toggle-show-hidden':await prefs.set('last-show-hidden',!prefs.getProperty('last-show-hidden'));return;
					case 'toggle-menubar':await prefs.set('last-menubar-visible',!prefs.getProperty('last-menubar-visible'));return;
					case 'toggle-statusbar':await prefs.set('last-statusbar-visible',!prefs.getProperty('last-statusbar-visible'));return;
					case 'paned-position':if(typeof message.payload==='number')await prefs.set('last-separator-position',Math.max(0,Math.round(message.payload)));return;
					case 'select-all':view.selectAllFiles();return;
					case 'select-none':view.unselectAllFiles();return;
					case 'invert-selection':view.invertSelection();context.send('focus-current-view');return;
					case 'request-select-pattern':{
						const directory=view.getCurrentDirectory()?.uri??null,id=++requestId;
						const icon=await services.icons.lookup('dialog-information',16,scale()).catch(()=>undefined);
						if(disposed||directory!==(view.getCurrentDirectory()?.uri??null))return;
						patternRequest={id,directory};context.send('select-pattern-dialog',{id,iconUrl:icon?.url??''});return;
					}
					case 'select-pattern-response':{
						const data=message.payload as {id?:number;pattern?:string;caseSensitive?:boolean;matchDiacritics?:boolean}|undefined;
						if(!patternRequest||data?.id!==patternRequest.id)return;
						const request=patternRequest;patternRequest=undefined;
						if(typeof data.pattern!=='string'||request.directory!==(view.getCurrentDirectory()?.uri??null))return;
						view.selectByPattern(data.pattern,data.caseSensitive===true,data.matchDiacritics===true);
						context.send('focus-current-view');return;
					}
					case 'open-root':await view.navigate(localLocation('/').uri);return;
					case 'open-desktop':{
						const special=await metadata.getSpecialDirs();
						const desktop=special.get('DESKTOP')??`${env.HOME??'/home/user'}/Desktop`;
						await view.navigate(localLocation(desktop).uri);
						return;
					}
					case 'open-uri-in-new-tab':{
						if(typeof message.payload==='string'&&message.payload)await addTab(message.payload,'switch');
						return;
					}
					case 'add-bookmark':{
						const selectedUris=view.getSelectedFiles();
						const selectedDirs=(await Promise.all(selectedUris.map(uri=>files.getForUri(uri).catch(()=>null))))
							.filter((file):file is ThunarFile=>!!file&&file.isDirectory());
						if(selectedDirs.length>0){
							for(const dir of selectedDirs)await shortcuts.addBookmark(dir.uri);
						}else{
							const dir=view.getCurrentDirectory();
							if(dir)await shortcuts.addBookmark(dir.uri);
						}
						return;
					}
					default:if(!await preferencesDialogs.receive(message))await session.receive(message);
				}
			}catch(error){context.send('error',error instanceof Error?error.message:String(error))}
		},
		dispose(){disposed=true;generation++;menuRecord=undefined;preferencesDialogs.dispose();propertiesDialogs.dispose();chooserDialogs.dispose();renamerDialogs.dispose();job?.abort();conflict?.resolve('cancel');conflict=undefined;createRequest=undefined;patternRequest=undefined;openFoldersRequest=undefined;clearRenameRequest();stopClipboard?.();stopIcons();stopScale();shortcuts.dispose();pathButtons.clear();for(const id of [...prefSignals,...tabPrefSignals])prefs.disconnect(id);tabs.dispose();resources.dispose()},
	};
	return program;
}
