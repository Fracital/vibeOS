// Thunar 4.21.7 c5787ce8: the worker side of the context menus of
// thunar-standard-view.c (thunar_standard_view_context_menu),
// thunar-location-buttons.c, thunar-shortcuts-view.c, thunar-window.c (tab
// and toolbar menus) and thunar-statusbar.c. GPL-2.0-or-later; see
// THUNAR.LICENSE. It reads the ThunarFiles, clipboard, applications,
// templates and custom actions the ThunarActionManager reads, hands them to
// the menu model (thunar-menu.ts) and resolves the menu icons.
import type { FileSystem, IconLookup } from '../../vgtk/platform/types';
import type { ThunarFile, ThunarFileCache, ExecutePolicy } from './thunar-file';
import type { ThunarFileMetadata } from './thunar-file-metadata';
import type { ThunarContentTypes } from './thunar-content-types';
import type { ThunarPreferences } from './thunar-preferences';
import { associationSource, fileListGetApplications, type AppInfo } from './thunar-file-applications';
import { zoomLevels } from './thunar-enum-types';
import {
	ActionManagerModel, contextMenuOrderModelLoad, pluginOrderItems, parseUcaXml, ucaAllMenuItems, ucaFileMenuItems, wallpaperFileMenuItems,
	standardViewContextMenu, locationButtonsContextMenu, shortcutsViewContextMenu, shortcutsVisibilityMenu,
	type ActionManagerState, type ActionManagerWidget, type ContextMenuOrder, type MenuFile, type MenuNode, type MenuTemplate,
	type ShortcutGroup, type ShortcutVisibilityRow, type ThunarxMenuItem, type UcaItem,
} from './thunar-menu';
import type { MenuNodeView } from './thunar-menu.view';

export interface ContextMenuServices {
	files:ThunarFileCache;
	metadata:ThunarFileMetadata;
	types:ThunarContentTypes;
	prefs:ThunarPreferences;
	fs:Pick<FileSystem,'readFile'|'readDir'|'stat'>;
	env:Readonly<Record<string,string>>;
	icons:IconLookup;
	scale:()=>number;
	home:string;
	// the association service thunar-file-applications.ts reads
	appInfo?:Parameters<typeof associationSource>[0]&{launchAppInfo(app:AppInfo,uris:readonly string[]):Promise<boolean>};
	canPaste:()=>Promise<boolean>;
}
// what a menu acts on once an item is activated
export interface ContextMenuTarget {
	// files_to_process and current_directory of the action manager
	files:ThunarFile[];
	directory:ThunarFile|null;
	selected:boolean;
	applications:AppInfo[];
	ucaItems?:readonly UcaItem[];
}

const shellScripts:Record<string,ExecutePolicy['shellScripts']>={THUNAR_EXECUTE_SHELL_SCRIPT_NEVER:'never',THUNAR_EXECUTE_SHELL_SCRIPT_ASK:'ask',THUNAR_EXECUTE_SHELL_SCRIPT_ALWAYS:'always'};
// thunar_file_can_execute's policy, as the properties dialog builds it
async function executePolicy(svc:ContextMenuServices):Promise<ExecutePolicy>{
	await svc.types.load();
	return {
		systemDataDirs:(svc.env.XDG_DATA_DIRS??'/usr/local/share:/usr/share').split(':').filter(dir=>dir.startsWith('/')),
		// no GVfs metadata in this runtime
		metadataSupported:false,
		shellScripts:shellScripts[svc.prefs.getProperty<string>('misc-exec-shell-scripts-by-default')]??'never',
		contentType:f=>svc.metadata.contentType(f),
		contentTypeCanExecute:type=>svc.types.canBeExecutable(type),
		contentTypeIsA:(type,supertype)=>svc.types.isA(type,supertype),
		contentTypeEquals:(a,b)=>svc.types.equals(a,b),
	};
}
// the ThunarFile predicates the menus read; can_execute only when asked,
// as thunar_action_manager_set_selected_files stops asking once one file
// is not executable
export async function describeMenuFile(file:ThunarFile,svc:ContextMenuServices,canExecute:boolean|(()=>Promise<boolean>)=false):Promise<MenuFile>{
	const executable=typeof canExecute==='function'?await canExecute():canExecute;
	return {
		uri:file.uri,displayName:file.getDisplayName(),directory:file.isDirectory(),shortcut:file.isShortcut(),mountable:file.isMountable(),
		canExecute:executable,desktopFile:file.isDesktopFile(),writable:file.isWritable(),local:file.path!==null,
		contentType:file.isDirectory()?'inode/directory':await svc.metadata.contentType(file).catch(()=>null),
		trash:file.isTrash(),trashed:file.isTrashed(),recent:file.isRecent(),trashItemCount:file.getTrashItemCount(),
	};
}
async function describeFiles(files:readonly ThunarFile[],svc:ContextMenuServices):Promise<MenuFile[]>{
	let policy:ExecutePolicy|undefined,allExecutable=true;
	const result:MenuFile[]=[];
	for(const file of files){
		const directory=file.isDirectory()||file.isShortcut()||file.isMountable();
		const ask=!directory&&allExecutable;
		const described=await describeMenuFile(file,svc,ask?async()=>{policy??=await executePolicy(svc);return (await svc.files.canExecute(file,policy).catch(()=>({canExecute:false}))).canExecute}:false);
		if(directory||(!described.canExecute&&!described.desktopFile))allExecutable=false;
		result.push(described);
	}
	return result;
}

// Default upstream uca.xml action when no user or system uca.xml is installed.
const defaultOpenTerminalUca:UcaItem={
	uniqueId:'open-terminal-here',
	name:'Open Terminal Here',
	submenu:'',
	description:'Example for a custom action',
	icon:'utilities-terminal',
	command:'exo-open --working-directory %f --launch TerminalEmulator',
	patterns:['*'],
	range:'1-1',
	types:1,
	multipleSelection:false,
};

// thunar_uca_model_load_from_file: xfce_resource_lookup (XFCE_RESOURCE_CONFIG,
// "Thunar/uca.xml"), the user config dir first
export async function loadUcaItems(svc:ContextMenuServices):Promise<UcaItem[]>{
	const dirs=[svc.env.XDG_CONFIG_HOME??svc.home+'/.config',...(svc.env.XDG_CONFIG_DIRS??'/etc/xdg').split(':')].filter(dir=>dir.startsWith('/'));
	for(const dir of dirs){
		let text:string;
		try{text=new TextDecoder().decode(await svc.fs.readFile(dir.replace(/\/$/,'')+'/Thunar/uca.xml'))}catch{continue}
		return parseUcaXml(text);
	}
	return [defaultOpenTerminalUca];
}
// thunar_action_manager_create_document_submenu_new: the Templates folder
// (G_USER_DIRECTORY_TEMPLATES, else ~/Templates) and
// thunar_io_scan_directory recursively with `misc-max-number-of-templates`
export async function scanTemplates(svc:ContextMenuServices):Promise<{path:string;templates:MenuTemplate[];limitReached:boolean}>{
	const special=(await svc.metadata.getSpecialDirs().catch(()=>new Map<string,string>())).get('TEMPLATES');
	const home=svc.home.replace(/\/+$/,'')||'/';
	const path=special&&special.replace(/\/+$/,'')!==home?special:home.replace(/\/$/,'')+'/Templates';
	let limit=svc.prefs.getProperty<number>('misc-max-number-of-templates');
	const templates:MenuTemplate[]=[];
	const scan=async(directory:string):Promise<void>=>{
		let names:string[];
		try{if(!(await svc.fs.stat(directory)).directory)return;names=await svc.fs.readDir(directory)}catch{return}
		for(const name of names){
			if(limit===0)break;
			limit--;
			const child=directory.replace(/\/$/,'')+'/'+name;
			const file=await svc.files.getForUri(child).catch(()=>null);
			if(!file)continue;
			const parent=await svc.files.getForUri(directory).catch(()=>null);
			templates.push({uri:file.uri,parentUri:parent?.uri??'',displayName:file.getDisplayName(),directory:file.isDirectory()});
			if(file.isDirectory())await scan(child);
		}
	};
	await scan(path);
	return {path,templates,limitReached:limit===0};
}

// the thunarx menu providers of the wasm build, in factory order: the
// in-tree custom actions, then thunar-wallpaper
async function customActions(svc:ContextMenuServices,uca:readonly UcaItem[],manager:{filesAreSelected:boolean;filesToProcess:readonly ThunarFile[];current:ThunarFile}):Promise<ThunarxMenuItem[]>{
	const files=manager.filesAreSelected?manager.filesToProcess:[manager.current];
	const mime=async(file:ThunarFile)=>file.isDirectory()?'inode/directory':await svc.metadata.contentType(file).catch(()=>null);
	const items:ThunarxMenuItem[]=[];
	// thunar_uca_model_match asks every file's name and mime type
	if(uca.length)items.push(...ucaFileMenuItems(uca,await Promise.all(files.map(async file=>({name:file.getBasename(),mimeType:await mime(file),local:file.path!==null})))));
	// twp_provider_get_file_menu_items; the wallpaper provider has no
	// folder menu items
	if(manager.filesAreSelected&&files.length===1){
		const file=files[0],type=await mime(file);
		items.push(...wallpaperFileMenuItems([{local:file.path!==null,directory:file.isDirectory(),mimeType:type,hasMimeType:other=>type!==null&&svc.types.equals(type,other)}]));
	}
	return items;
}
// thunar_context_menu_order_model_get_default with
// thunar_context_menu_order_model_get_plugin_actions
export function contextMenuOrder(svc:ContextMenuServices,uca:readonly UcaItem[]):ContextMenuOrder{
	const wallpaper=[{name:'Twp_setwallpaper',label:'Set as wallpaper',tooltip:null,icon:'preferences-desktop-wallpaper'}];
	return contextMenuOrderModelLoad(svc.prefs.getProperty<string|null>('last-context-menu-items'),pluginOrderItems([ucaAllMenuItems(uca),wallpaper]));
}

// thunar_action_manager_set_selection plus everything append_menu_item reads
export async function actionManagerState(svc:ContextMenuServices,widget:ActionManagerWidget,current:ThunarFile,selected:readonly ThunarFile[],uca:readonly UcaItem[],searchMode=false):Promise<{state:ActionManagerState;target:ContextMenuTarget}>{
	const filesToProcess=selected.length?[...selected]:[current];
	const [currentDescribed,selectedDescribed]=await Promise.all([describeMenuFile(current,svc),describeFiles(selected,svc)]);
	const parent=await svc.files.getParent(filesToProcess[0]).catch(()=>null);
	const parentFolder=parent?await describeMenuFile(parent,svc):null;
	const service=svc.appInfo;
	const applications=service?await fileListGetApplications(filesToProcess,associationSource(service),{contentType:f=>f.isDirectory()?Promise.resolve('inode/directory'):svc.metadata.contentType(f),contentTypeEquals:(a,b)=>svc.metadata.contentTypeEquals(a,b)}).catch(()=>[]):[];
	const templates=await scanTemplates(svc);
	const state:ActionManagerState={
		widget,currentDirectory:currentDescribed,selectedFiles:selectedDescribed,parentFolder,device:null,location:null,searchMode,
		canPaste:await svc.canPaste().catch(()=>false),showDeleteAction:svc.prefs.getProperty<boolean>('misc-show-delete-action'),focusedEditable:null,
		applications:applications.map(app=>({id:app.id,name:app.name})),
		hasShortcutSidepane:svc.prefs.getProperty<string>('last-side-pane')==='THUNAR_SIDEPANE_TYPE_SHORTCUTS',
		sendtoDevices:[],sendtoApplications:[],
		templatesPath:templates.path,templates:templates.templates,templatesLimitReached:templates.limitReached,
		customActions:await customActions(svc,uca,{filesAreSelected:selected.length>0,filesToProcess,current}),
	};
	return {state,target:{files:filesToProcess,directory:current,selected:selected.length>0,applications,ucaItems:uca}};
}

// the view parts of thunar_standard_view_append_menu_items
export interface StandardViewMenuSource {
	sortColumn:string;sortOrder:'ascending'|'descending';viewType:string;zoomLevel:string;
}
// thunar_standard_view_context_menu: the window's action manager with the
// view's folder and selection
export async function buildStandardViewMenu(svc:ContextMenuServices,current:ThunarFile,selected:readonly ThunarFile[],view:StandardViewMenuSource):Promise<{items:MenuNode[];target:ContextMenuTarget}>{
	const uca=await loadUcaItems(svc);
	const {state,target}=await actionManagerState(svc,'window',current,selected,uca);
	const zoom=zoomLevels.findIndex(level=>view.zoomLevel==='THUNAR_ZOOM_LEVEL_'+level+'_PERCENT');
	const items=standardViewContextMenu(new ActionManagerModel(state),{
		sortColumn:view.sortColumn,sortOrder:view.sortOrder,
		foldersFirst:svc.prefs.getProperty<boolean>('misc-folders-first'),hiddenLast:svc.prefs.getProperty<boolean>('misc-hidden-last'),
		currentDirectoryTrashed:current.isTrashed(),detailsView:view.viewType==='ThunarDetailsView',
		expandableFolders:svc.prefs.getProperty<boolean>('misc-expandable-folders'),
	},contextMenuOrder(svc,uca),{zoomLevel:zoom<0?0:zoom,zoomLevels:zoomLevels.length});
	return {items,target};
}
// thunar_location_buttons_context_menu: the buttons' own action manager has
// the button's folder as current directory and selection
export async function buildLocationButtonMenu(svc:ContextMenuServices,file:ThunarFile,currentDirectory:ThunarFile|null):Promise<{items:MenuNode[];target:ContextMenuTarget}>{
	const uca=await loadUcaItems(svc);
	const {state,target}=await actionManagerState(svc,'location-buttons',file,[file],uca);
	return {items:locationButtonsContextMenu(new ActionManagerModel(state),currentDirectory!==null&&currentDirectory.uri===file.uri,contextMenuOrder(svc,uca)),target};
}
// thunar_shortcuts_view_context_menu for an item row with a ThunarFile
export async function buildShortcutMenu(svc:ContextMenuServices,file:ThunarFile,group:ShortcutGroup):Promise<{items:MenuNode[];target:ContextMenuTarget}>{
	const uca=await loadUcaItems(svc);
	const {state,target}=await actionManagerState(svc,'shortcuts-view',file,[file],uca);
	const items=shortcutsViewContextMenu(new ActionManagerModel(state),{group,file:state.selectedFiles[0],location:null,device:null},contextMenuOrder(svc,uca));
	return {items,target};
}
export {shortcutsVisibilityMenu,type ShortcutVisibilityRow};

// gtk_image_new_from_gicon (application icons) and the icon factory's 16px
// file icons (templates), at the menu size. A gtk_image_new_from_icon_name
// item keeps its name: the view's GtkImage resolves it as a GThemedIcon
// (with the symbolic or regular alternate), which an exact-name lookup here
// missed for zoom-in, zoom-out and zoom-original.
export async function resolveMenuIcons(nodes:readonly MenuNode[],svc:ContextMenuServices,apps:readonly AppInfo[]):Promise<MenuNodeView[]>{
	return Promise.all(nodes.map(async node=>{
		if(node.kind==='separator')return node;
		const view:MenuNodeView={...node};
		const icon=node.icon;
		if(icon?.kind==='app'){
			const name=apps.find(app=>app.id===icon.appId)?.icon;
			view.iconUrl=name?(await svc.icons.lookup(name,16,svc.scale()).catch(()=>undefined))?.url??'':'';
		}else if(icon?.kind==='file'){
			const file=await svc.files.getForUri(icon.uri).catch(()=>null);
			view.iconUrl=file?await svc.metadata.icon(file,16,svc.scale()).catch(()=>'')??'':'';
		}
		if(node.submenu)view.submenu=await resolveMenuIcons(node.submenu,svc,apps);
		return view;
	}));
}
// the item an index path names
export function menuNodeAt(nodes:readonly MenuNode[],path:readonly number[]):MenuNode|undefined{
	let list:readonly MenuNode[]|undefined=nodes,node:MenuNode|undefined;
	for(const index of path){
		node=list?.[index];
		if(!node||node.kind==='separator')return node;
		list=node.submenu;
	}
	return node;
}
