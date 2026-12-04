// Thunar 4.21.7 c5787ce8: thunar/thunar-menu.c, the menu parts of
// thunar/thunar-action-manager.c, thunar/thunar-context-menu-order-model.c,
// the context menus of thunar-standard-view.c, thunar-details-view.c,
// thunar-window.c, thunar-shortcuts-view.c, thunar-location-buttons.c and
// thunar-statusbar.c, the thunarx menu items of thunar-uca/ and
// plugins/thunar-wallpaper/twp-provider.c, and the libxfce4ui menu item
// helpers (xfce-gtk-extensions.c). GPL-2.0-or-later; see THUNAR.LICENSE.
// Worker-free: callers describe files, the clipboard, applications and
// preferences; the functions build the item list GTK would hold, so menu
// content is testable without widgets. Activation is an action name the
// window worker dispatches.

// GtkMenuItem kinds xfce_gtk_*_new create: plain (gtk_menu_item_new_with_*),
// image (GtkImageMenuItem), check (GtkCheckMenuItem) and radio (a check item
// drawn as radio, xfce_gtk_radio_menu_item_new).
export type MenuItemKind='item'|'image'|'check'|'radio';
export type MenuIcon={kind:'name';name:string}|{kind:'app';appId:string}|{kind:'file';uri:string};
export interface MenuSeparator {kind:'separator'}
export interface MenuItem {
	kind:MenuItemKind;
	label:string;
	// gtk_*_new_with_mnemonic (TRUE) or gtk_*_new_with_label (FALSE)
	useUnderline:boolean;
	tooltip:string|null;
	icon:MenuIcon|null;
	// the accelerator the GtkAccelLabel shows ('' for none, or after
	// thunar_gtk_menu_hide_accel_labels), in gtk_accelerator_parse syntax
	accel:string;
	sensitive:boolean;
	active?:boolean;
	// g_object_set_data "id" for ThunarContextMenuOrderModel
	id?:string;
	// the activate or toggled handler, dispatched by the window worker
	action?:string;
	arg?:string|number|null;
	submenu?:MenuNode[];
}
export type MenuNode=MenuItem|MenuSeparator;
export const isSeparator=(node:MenuNode):node is MenuSeparator=>node.kind==='separator';

// XfceGtkActionEntry: accel_path, default accelerator, menu item type,
// label, tooltip and icon name.
interface ActionEntry {accelPath:string;accel:string;type:MenuItemKind;label:string|null;tooltip:string|null;icon:string|null}
const entry=(accelPath:string,accel:string,type:MenuItemKind,label:string|null,tooltip:string|null,icon:string|null):ActionEntry=>({accelPath,accel,type,label,tooltip,icon});

// thunar_action_manager_action_entries (thunar-action-manager.c:323-368)
export const actionManagerEntries={
	open:entry('<Actions>/ThunarActionManager/open','<Primary>O','image','_Open',null,'document-open'),
	execute:entry('<Actions>/ThunarActionManager/execute','','image','_Execute',null,'system-run'),
	editLauncher:entry('<Actions>/ThunarActionManager/edit-launcher','','image','Edit _Launcher','Edit the selected launcher','gtk-edit'),
	openInTab:entry('<Actions>/ThunarActionManager/open-in-new-tab','<Primary><shift>P','item','Open in new _Tab',null,null),
	openInWindow:entry('<Actions>/ThunarActionManager/open-in-new-window','<Primary><shift>O','item','Open in new _Window',null,null),
	openLocation:entry('<Actions>/ThunarActionManager/open-location','','image','Open Item _Location','Navigate to the folder in which the selected file is located','go-jump'),
	openWithOther:entry('<Actions>/ThunarActionManager/open-with-other','','item','Ope_n With Other Application...','Choose another application with which to open the selected file',null),
	setDefaultApp:entry('<Actions>/ThunarStandardView/set-default-app','','item','Set Defa_ult Application...','Choose an application which should be used by default to open the selected file',null),
	sendtoMenu:entry('<Actions>/ThunarWindow/sendto-menu','','item','_Send To',null,null),
	sendtoShortcuts:entry('<Actions>/ThunarShortcutsPane/sendto-shortcuts','<Primary>D','image','_Add Bookmark','Create bookmarks for all selected folders. If nothing is selected, the current folder is bookmarked.','bookmark-new'),
	sendtoDesktop:entry('<Actions>/ThunarActionManager/sendto-desktop','','item','Send to _Desktop',null,'user-desktop'),
	properties:entry('<Actions>/ThunarStandardView/properties','<Alt>Return','image','_Properties...','View the properties of the selected file','document-properties'),
	makeLink:entry('<Actions>/ThunarStandardView/make-link','','item','Ma_ke Link',null,null),
	duplicate:entry('<Actions>/ThunarStandardView/duplicate','','item','Dup_licate',null,null),
	rename:entry('<Actions>/ThunarStandardView/rename','F2','item','_Rename...',null,null),
	emptyTrash:entry('<Actions>/ThunarWindow/empty-trash','','image','_Empty Trash','Delete all files and folders in the Trash',null),
	removeFromRecent:entry('<Actions>/ThunarWindow/remove-from-recent','','item','_Remove from Recent','Remove the selected files from Recent',null),
	createFolder:entry('<Actions>/ThunarStandardView/create-folder','<Primary><shift>N','image','Create _Folder...','Create an empty folder within the current folder','folder-new'),
	createDocument:entry('<Actions>/ThunarStandardView/create-document','','image','Create _Document','Create a new document from a template','document-new'),
	restore:entry('<Actions>/ThunarActionManager/restore','','item','_Restore',null,null),
	restoreShow:entry('<Actions>/ThunarActionManager/restore-show','','item','Restore and S_how',null,null),
	moveToTrash:entry('<Actions>/ThunarActionManager/move-to-trash','','image','Mo_ve to Trash',null,'user-trash'),
	delete:entry('<Actions>/ThunarActionManager/delete','','image','_Delete',null,'edit-delete'),
	paste:entry('<Actions>/ThunarActionManager/paste','<Primary>V','image','_Paste','Move or copy files previously selected by a Cut or Copy command','edit-paste'),
	pasteIntoFolder:entry('<Actions>/ThunarActionManager/paste-into-folder','','image','_Paste Into Folder','Move or copy files previously selected by a Cut or Copy command into the selected folder','edit-paste'),
	pasteLink:entry('<Actions>/ThunarActionManager/paste-link','','image','_Paste Link','Create link to files previously selected by a Cut or Copy command','edit-paste'),
	copy:entry('<Actions>/ThunarActionManager/copy','<Primary>C','image','_Copy',null,'edit-copy'),
	cut:entry('<Actions>/ThunarActionManager/cut','<Primary>X','image','Cu_t',null,'edit-cut'),
	mount:entry('<Actions>/ThunarActionManager/mount','','item','_Mount','Mount the selected device',null),
	unmount:entry('<Actions>/ThunarActionManager/unmount','','item','_Unmount','Unmount the selected device',null),
	eject:entry('<Actions>/ThunarActionManager/eject','','item','_Eject','Eject the selected device',null),
} as const;
export type ActionManagerAction=keyof typeof actionManagerEntries;

// thunar_standard_view_action_entries (thunar-standard-view.c), the
// arrange items part
const standardViewEntries={
	arrangeItemsMenu:entry('<Actions>/ThunarStandardView/arrange-items-menu','','item','Arran_ge Items',null,null),
	sortByName:entry('<Actions>/ThunarStandardView/sort-by-name','','radio','By _Name','Keep items sorted by their name',null),
	sortBySize:entry('<Actions>/ThunarStandardView/sort-by-size','','radio','By _Size','Keep items sorted by their size',null),
	sortByType:entry('<Actions>/ThunarStandardView/sort-by-type','','radio','By _Type','Keep items sorted by their type',null),
	sortByMtime:entry('<Actions>/ThunarStandardView/sort-by-mtime','','radio','By _Modification Date','Keep items sorted by their modification date',null),
	sortByDtime:entry('<Actions>/ThunarStandardView/sort-by-dtime','','radio','By D_eletion Date','Keep items sorted by their deletion date',null),
	sortAscending:entry('<Actions>/ThunarStandardView/sort-ascending','','radio','_Ascending','Sort items in ascending order',null),
	sortDescending:entry('<Actions>/ThunarStandardView/sort-descending','','radio','_Descending','Sort items in descending order',null),
	sortFoldersFirst:entry('<Actions>/ThunarStandardView/sort-folders-first','','check','_Folders First','Sort folders before files',null),
	sortHiddenLast:entry('<Actions>/ThunarStandardView/sort-hidden-last','','check','_Hidden Files Last','Sort hidden files after other files',null),
};
// thunar_details_view_action_entries (thunar-details-view.c)
const detailsViewEntries={
	configureColumns:entry('<Actions>/ThunarStandardView/configure-columns','','item','Configure _Columns...','Configure the columns in the detailed list view',null),
	expandableFolders:entry('<Actions>/ThunarDetailsView/expandable-folders','','check','E_xpandable Folders','Allow tree like expansion of folders',null),
};
// thunar_window_action_entries (thunar-window.c), the entries the context
// menus use
export const windowEntries={
	newTab:entry('<Actions>/ThunarWindow/new-tab','<Primary>t','image','New _Tab','Open a new tab for the displayed location','tab-new'),
	detachTab:entry('<Actions>/ThunarWindow/detach-tab','','image','Detac_h Tab','Open current folder in a new window',null),
	switchPrevTab:entry('<Actions>/ThunarWindow/switch-previous-tab','<Primary>Page_Up','image','_Previous Tab','Switch to Previous Tab','go-previous'),
	switchNextTab:entry('<Actions>/ThunarWindow/switch-next-tab','<Primary>Page_Down','image','_Next Tab','Switch to Next Tab','go-next'),
	closeTab:entry('<Actions>/ThunarWindow/close-tab','<Primary>w','image','Close Ta_b','Close this folder','window-close'),
	viewMenubar:entry('<Actions>/ThunarWindow/view-menubar','<Primary>m','check','_Menubar',"Change the visibility of this window's menubar",'open-menu'),
	configureToolbar:entry('<Actions>/ThunarWindow/view-configure-toolbar','','item','Configure _Toolbar...','Configure the toolbar',null),
	zoomIn:entry('<Actions>/ThunarWindow/zoom-in','<Primary>plus','image','Zoom I_n','Show the contents in more detail','zoom-in'),
	zoomOut:entry('<Actions>/ThunarWindow/zoom-out','<Primary>minus','image','Zoom _Out','Show the contents in less detail','zoom-out'),
	zoomReset:entry('<Actions>/ThunarWindow/zoom-reset','<Primary>0','image','Normal Si_ze','Show the contents at the normal size','zoom-original'),
};
// thunar_shortcuts_view_action_entries (thunar-shortcuts-view.c)
const shortcutsViewEntries={
	renameBookmark:entry('<Actions>/ThunarShortcutsView/rename-bookmark','','item','Re_name Shortcut',null,''),
	removeBookmark:entry('<Actions>/ThunarShortcutsView/remove-bookmark','','image','_Remove Shortcut',null,'list-remove'),
};
// thunar_status_bar_action_entries (thunar-statusbar.c:88-96)
const statusBarEntries={
	size:entry('<Actions>/ThunarStatusBar/toggle-size','','check','Size','Show size',null),
	sizeInBytes:entry('<Actions>/ThunarStatusBar/toggle-size-in-bytes','','check','Size in bytes','Show size in bytes',null),
	filetype:entry('<Actions>/ThunarStatusBar/toggle-filetype','','check','Filetype','Show filetype',null),
	displayName:entry('<Actions>/ThunarStatusBar/toggle-display-name','','check','Display Name','Show display name',null),
	lastModified:entry('<Actions>/ThunarStatusBar/toggle-last-modified','','check','Last Modified','Show last modified',null),
	hiddenCount:entry('<Actions>/ThunarStatusBar/toggle-hidden-count','','check','Hidden Files Count','Show hidden files count',null),
};
// ThunarStatusBarInfo (thunar-enum-types.h:466-471)
export const statusBarInfo={size:1<<0,sizeInBytes:1<<1,filetype:1<<2,displayName:1<<3,lastModified:1<<4,hiddenCount:1<<5} as const;

// thunar_util_accel_path_to_id: "<Actions>/ThunarWindow/reload" -> "reload"
export function accelPathToId(accelPath:string|null):string|undefined{
	if(accelPath==null)return undefined;
	const id=accelPath.slice(accelPath.lastIndexOf('/')+1);
	return id===''?undefined:id;
}
const idOf=(e:ActionEntry)=>accelPathToId(e.accelPath);
// the action name the window worker dispatches: the entry id
const actionOf=(e:ActionEntry)=>idOf(e)!;

// xfce_gtk_menu_item_fill_base and xfce_gtk_menu_item_set_accel_label: the
// accel label shows the accel map entry of the accel path, which
// xfce_gtk_accel_map_add_entries seeded with the entry's default
function makeItem(kind:MenuItemKind,label:string,tooltip:string|null,accel:string,icon:MenuIcon|null,action?:string,arg?:string|number|null):MenuItem{
	const item:MenuItem={kind,label,useUnderline:true,tooltip,icon,accel,sensitive:true};
	if(action!==undefined)item.action=action;
	if(arg!==undefined)item.arg=arg;
	return item;
}
// xfce_gtk_menu_item_new_from_action_entry; a NULL callback (null) leaves
// the item without an activate handler
function fromEntry(e:ActionEntry,action:string|null=actionOf(e)):MenuItem{
	return makeItem(e.type==='image'?'image':'item',e.label??'',e.tooltip,e.accel,e.type==='image'&&e.icon?{kind:'name',name:e.icon}:null,action??undefined);
}
// xfce_gtk_toggle_menu_item_new_from_action_entry
function toggleFromEntry(e:ActionEntry,active:boolean,action:string=actionOf(e)):MenuItem{
	const item=makeItem(e.type==='radio'?'radio':'check',e.label??'',e.tooltip,e.accel,null,action);
	item.active=active;return item;
}
// thunar_context_menu_item_set_id_by_entry
const setId=(item:MenuItem,e:ActionEntry)=>{const id=idOf(e);if(id!==undefined)item.id=id;return item};
// xfce_gtk_menu_append_separator
const appendSeparator=(menu:MenuNode[])=>{menu.push({kind:'separator'})};

// thunar_gtk_menu_hide_accel_labels: every item of the menu and its submenus
export function hideAccelLabels(menu:MenuNode[]):void{
	for(const node of menu){
		if(isSeparator(node))continue;
		node.accel='';
		if(node.submenu)hideAccelLabels(node.submenu);
	}
}

// ---------------------------------------------------------------------------
// ThunarContextMenuOrderModel (thunar-context-menu-order-model.c)

export const THUNAR_UCA_ACTION_ID_PREFIX='uca-action-';
export const THUNAR_PLUGIN_ACTION_ID_PREFIX='plugin-action-';
// thunar_is_uca_action_id, thunar_is_plugin_action_id,
// thunar_normalize_plugin_action_id (thunar-action-manager.c:3659-3701)
export const isUcaActionId=(id:string|null|undefined)=>id!=null&&id.startsWith(THUNAR_UCA_ACTION_ID_PREFIX);
export const isPluginActionId=(id:string|null|undefined)=>id!=null&&(id.startsWith(THUNAR_PLUGIN_ACTION_ID_PREFIX)||isUcaActionId(id));
export function normalizePluginActionId(id:string|null):string{
	if(id===null)return THUNAR_PLUGIN_ACTION_ID_PREFIX+'unnamed';
	return isUcaActionId(id)?id:THUNAR_PLUGIN_ACTION_ID_PREFIX+id;
}
export interface ContextMenuOrderItem {id:string;visibility:boolean}
export interface ContextMenuOrder {items:ContextMenuOrderItem[];pluginActionsPosition:number}

// thunar_context_menu_order_model_init_prototypes_table: the separator and
// the right click entries of the action manager, the standard view, the
// details view and the window
const prototypeIds=new Set<string>([
	'separator',
	...(['open','execute','editLauncher','openInTab','openInWindow','openLocation','openWithOther','setDefaultApp','sendtoMenu','sendtoShortcuts','sendtoDesktop','properties','makeLink','duplicate','rename','emptyTrash','removeFromRecent','createFolder','createDocument','restore','restoreShow','moveToTrash','delete','paste','pasteIntoFolder','pasteLink','copy','cut','mount','unmount','eject'] as const).map(key=>idOf(actionManagerEntries[key])!),
	idOf(standardViewEntries.arrangeItemsMenu)!,
	idOf(detailsViewEntries.configureColumns)!,idOf(detailsViewEntries.expandableFolders)!,
	idOf(windowEntries.zoomIn)!,idOf(windowEntries.zoomOut)!,idOf(windowEntries.zoomReset)!,
]);

// thunar_context_menu_order_model_get_items_default_order
function defaultOrder(pluginActions:readonly ContextMenuOrderItem[]):ContextMenuOrderItem[]{
	const items:ContextMenuOrderItem[]=[];
	const item=(id:string)=>{if(prototypeIds.has(id))items.push({id,visibility:true})};
	const separator=()=>item('separator');
	item('create-folder');item('create-document');separator();
	item('execute');separator();
	item('edit-launcher');item('open');item('open-in-new-tab');item('open-in-new-window');separator();
	item('open-with-other');separator();
	item('set-default-app');separator();
	item('open-location');separator();
	item('sendto-menu');separator();
	item('cut');item('copy');item('paste-into-folder');item('paste');item('paste-link');separator();
	item('move-to-trash');item('delete');item('empty-trash');separator();
	item('duplicate');item('make-link');item('rename');separator();
	item('restore');item('restore-show');item('remove-from-recent');separator();
	// plugin actions that are not received here count as unrecognized
	for(const plugin of pluginActions)items.push({id:plugin.id,visibility:plugin.visibility});
	separator();
	item('arrange-items-menu');item('configure-columns');item('expandable-folders');separator();
	item('mount');item('unmount');item('eject');separator();
	item('zoom-in');item('zoom-out');item('zoom-reset');separator();
	item('properties');
	return items;
}
// thunar_context_menu_order_model_set_plugin_actions_position
function pluginActionsPosition(items:readonly ContextMenuOrderItem[]):number{
	let position=items.length;
	items.forEach((item,index)=>{if(isPluginActionId(item.id))position=index+1});
	return position;
}
// thunar_context_menu_order_model_load: `last-context-menu-items` (NULL by
// default) in the user order, unknown default items appended hidden
export function contextMenuOrderModelLoad(content:string|null,pluginActions:readonly ContextMenuOrderItem[]):ContextMenuOrder{
	let remaining:ContextMenuOrderItem[]|null=defaultOrder(pluginActions);
	let items:ContextMenuOrderItem[]=[];
	if(content!==null){
		for(const part of content.split(',')){
			const data=part.split(':');
			const visibility=data[1]!=='0';
			if(data[0]==='separator'){items.push({id:'separator',visibility});continue}
			const index=remaining.findIndex(item=>item.id===data[0]);
			if(index>=0){const [item]=remaining.splice(index,1);item.visibility=visibility;items.push(item)}
		}
	}else{items=remaining;remaining=null}
	if(remaining!==null){
		const newPlugins=remaining.filter(item=>isPluginActionId(item.id));
		remaining=remaining.filter(item=>!isPluginActionId(item.id));
		if(newPlugins.length){
			let last=-1;
			items.forEach((item,index)=>{if(isPluginActionId(item.id))last=index+1});
			if(last===-1)last=items.length;
			for(const plugin of newPlugins)items.splice(last++,0,plugin);
		}
		// items new to this version are appended and hidden; separators
		// cannot be told apart from removed ones and are dropped
		for(const item of remaining)if(item.id!=='separator')items.push({id:item.id,visibility:false});
	}
	return {items,pluginActionsPosition:pluginActionsPosition(items)};
}

// thunar_menu_remove_all_separators, thunar_menu_reorder and
// thunar_menu_insert_separators (thunar-menu.c:247-419)
function applyContextMenuOrder(menu:MenuNode[],order:ContextMenuOrder):void{
	const newOrder=order.items,position=order.pluginActionsPosition;
	for(let i=menu.length-1;i>=0;i--)if(isSeparator(menu[i]))menu.splice(i,1);
	let children:MenuItem[]=menu as MenuItem[];children=[...children];
	const unlisted:MenuItem[]=[];
	if(newOrder.length===0)menu.length=0;
	else for(const child of children)if(child.id!==undefined&&isPluginActionId(child.id)&&!newOrder.some(item=>item.id===child.id))unlisted.push(child);
	const reorderChild=(child:MenuItem,index:number)=>{const at=menu.indexOf(child);if(at<0)return;menu.splice(at,1);menu.splice(index,0,child)};
	const removeChild=(child:MenuItem)=>{const at=children.indexOf(child);if(at>=0)children.splice(at,1)};
	let ljIndex=0;
	newOrder.forEach((item,liIndex)=>{
		if(item.visibility){
			const child=children.find(candidate=>candidate.id===item.id);
			if(child){reorderChild(child,ljIndex);removeChild(child);++ljIndex}
		}
		if(liIndex+1===position)for(const child of unlisted){reorderChild(child,ljIndex);removeChild(child);++ljIndex}
	});
	// what the model hides is removed
	if(newOrder.length)for(const child of children){const at=menu.indexOf(child);if(at>=0)menu.splice(at,1)}
	// thunar_menu_insert_separators
	const items=[...menu] as MenuItem[];
	let allow=false,liIndex=0,li=0;
	for(let lj=0;li<items.length&&lj<newOrder.length;lj++){
		const item=newOrder[lj];
		if(item.visibility){
			if(item.id==='separator'){if(allow){menu.splice(liIndex++,0,{kind:'separator'});allow=false}}
			else if(item.id===items[li].id){++liIndex;++li;allow=true}
		}
		if(lj+1===position&&unlisted.length&&li<items.length&&items[li]===unlisted[0]){liIndex+=unlisted.length;li+=unlisted.length}
	}
}

// ---------------------------------------------------------------------------
// ThunarActionManager (thunar-action-manager.c)

// what the menus read of a ThunarFile
export interface MenuFile {
	uri:string;
	displayName:string;
	// thunar_file_is_directory, _is_shortcut, _is_mountable
	directory:boolean;
	shortcut?:boolean;
	mountable?:boolean;
	// thunar_file_can_execute
	canExecute:boolean;
	// thunar_file_is_desktop_file
	desktopFile:boolean;
	// thunar_file_is_writable
	writable:boolean;
	// a local path (g_file_get_path != NULL)
	local:boolean;
	// thunar_file_get_content_type
	contentType:string|null;
	// thunar_file_is_trash, _is_trashed, _is_recent
	trash?:boolean;
	trashed?:boolean;
	recent?:boolean;
	trashItemCount?:number;
}
// a ThunarDevice (thunar-device.c)
export interface MenuDevice {mounted:boolean;volume:boolean;canEject:boolean;ejectLabel:string}
// a GAppInfo of thunar_file_list_get_applications
export interface MenuApplication {id:string;name:string}
// a template of thunar_io_scan_directory over the Templates folder
export interface MenuTemplate {uri:string;parentUri:string;displayName:string;directory:boolean}
// a ThunarxMenuItem of a menu provider (name, label, tooltip, icon)
export interface ThunarxMenuItem {name:string;label:string;tooltip:string|null;icon:string|null;submenu?:ThunarxMenuItem[]}
export type ActionManagerWidget='window'|'tree-view'|'shortcuts-view'|'location-buttons';
export interface ActionManagerState {
	widget:ActionManagerWidget;
	currentDirectory:MenuFile|null;
	// the selected files (empty: nothing selected, the current folder is used)
	selectedFiles:readonly MenuFile[];
	// thunar_file_get_parent of the first file to process
	parentFolder:MenuFile|null;
	device?:MenuDevice|null;
	location?:string|null;
	searchMode:boolean;
	// thunar_clipboard_manager_get_can_paste
	canPaste:boolean;
	// `misc-show-delete-action`
	showDeleteAction:boolean;
	// thunar_gtk_get_focused_widget is a GtkEditable
	focusedEditable?:{canCut:boolean;canCopy:boolean;canPaste:boolean}|null;
	// thunar_file_list_get_applications (files_to_process), default first
	applications:readonly MenuApplication[];
	// thunar_window_has_shortcut_sidepane
	hasShortcutSidepane:boolean;
	// thunar_device_monitor_get_devices and thunar_sendto_model_get_matching
	sendtoDevices?:readonly {id:string;name:string;icon:string|null}[];
	sendtoApplications?:readonly MenuApplication[];
	// the Templates folder, its scan (null: nothing scanned) and whether the
	// `misc-max-number-of-templates` limit ran out
	templatesPath:string;
	templates:readonly MenuTemplate[]|null;
	templatesLimitReached:boolean;
	// thunarx menu providers: file items for the selection, folder items
	// for the current folder when nothing is selected
	customActions:readonly ThunarxMenuItem[];
}

export class ActionManagerModel {
	readonly state:ActionManagerState;
	readonly filesToProcess:readonly MenuFile[];
	readonly filesAreSelected:boolean;
	readonly nFilesToProcess:number;
	readonly nDirectoriesToProcess:number;
	readonly nRegularsToProcess:number;
	readonly filesAreAllExecutable:boolean;
	readonly singleDirectoryToProcess:boolean;
	readonly singleFolder:MenuFile|null;
	readonly parentFolder:MenuFile|null;
	// thunar_action_manager_set_selected_files: the counts every menu
	// decision reads
	constructor(state:ActionManagerState){
		this.state=state;
		this.filesAreSelected=state.selectedFiles.length>0;
		this.filesToProcess=state.currentDirectory===null?[]:this.filesAreSelected?[...state.selectedFiles]:[state.currentDirectory];
		let directories=0,regulars=0,executable=true;
		for(const file of this.filesToProcess){
			if(file.directory||file.shortcut||file.mountable){++directories;executable=false}
			else{
				if(executable&&!file.canExecute&&!file.desktopFile)executable=false;
				++regulars;
			}
		}
		this.nFilesToProcess=this.filesToProcess.length;this.nDirectoriesToProcess=directories;this.nRegularsToProcess=regulars;
		this.filesAreAllExecutable=executable;
		this.singleDirectoryToProcess=directories===1&&this.nFilesToProcess===1;
		this.singleFolder=this.singleDirectoryToProcess?this.filesToProcess[0]:null;
		this.parentFolder=this.filesToProcess.length?state.parentFolder:null;
	}
	private get current():MenuFile{return this.state.currentDirectory!}
	private get searchMode():boolean{return this.state.searchMode}
	// thunar_action_manager_append_menu_item
	appendMenuItem(menu:MenuNode[],action:ActionManagerAction,force:boolean):MenuItem|null{
		const e=actionManagerEntries[action],state=this.state,n=this.nFilesToProcess;
		if(this.filesToProcess.length===0&&!state.device)return null;
		const ngettext=(one:string,many:string,count:number)=>count===1?one:many;
		const image=(label:string,tooltip:string|null)=>makeItem('image',label,tooltip,e.accel,e.icon?{kind:'name',name:e.icon}:null,actionOf(e));
		const plain=(label:string,tooltip:string|null)=>makeItem('item',label,tooltip,e.accel,null,actionOf(e));
		const parentWritable=this.parentFolder!==null&&this.parentFolder.writable;
		let item:MenuItem;
		switch(action){
			case 'open':item=image(e.label!,ngettext('Open the selected file','Open the selected files',n));break;
			case 'execute':item=image(e.label!,ngettext('Execute the selected file','Execute the selected files',n));break;
			case 'editLauncher':item=fromEntry(e);break;
			case 'openInTab':{
				const count=n>0?n:1;
				item=plain(count===1?`Open in ${count} new _Tab`:`Open in ${count} New _Tabs`,count===1?`Open the selected directory in ${count} new tab`:`Open the selected directories in ${count} new tabs`);break;
			}
			case 'openInWindow':{
				const count=n>0?n:1;
				item=plain(count===1?`Open in ${count} new _Window`:`Open in ${count} New _Windows`,count===1?`Open the selected directory in ${count} new window`:`Open the selected directories in ${count} new windows`);break;
			}
			case 'openWithOther':item=plain(e.label!,e.tooltip);break;
			case 'setDefaultApp':if(n!==1)return null;item=fromEntry(e);break;
			case 'sendtoMenu':
				if(!this.filesAreSelected)return null;
				item=fromEntry(e,null);item.submenu=this.buildSendtoSubmenu();break;
			case 'sendtoShortcuts':if(this.nDirectoriesToProcess<=0)return null;item=fromEntry(e);break;
			case 'makeLink':case 'duplicate':{
				const show=this.current.writable&&this.filesAreSelected&&!this.current.trash;
				if(!show&&!force)return null;
				item=action==='makeLink'?plain(ngettext('Ma_ke Link','Ma_ke Links',n),ngettext('Create a symbolic link for the selected file','Create a symbolic link for each selected file',n)):plain(e.label!,e.tooltip);
				item.sensitive=show&&parentWritable&&!this.searchMode;break;
			}
			case 'rename':{
				const show=this.current.writable&&this.filesAreSelected&&!this.current.trash;
				if(!show&&!force)return null;
				item=plain(n===1?e.label!:'Bulk _Rename...',ngettext('Rename the selected file','Rename the selected files',n));
				item.sensitive=show&&parentWritable;break;
			}
			case 'restore':case 'restoreShow':
				if(!this.filesAreSelected||!this.current.trash)return null;
				item=plain(e.label!,action==='restore'?ngettext('Restore the selected file to its original location','Restore the selected files to its original location',n):ngettext('Restore the selected file to its original location and open the location in a new window/tab','Restore the selected files to their original locations and open the locations in a new window/tab',n));
				item.sensitive=this.current.writable;break;
			case 'moveToTrash':{
				const show=this.filesAreSelected;
				if(!show&&!force)return null;
				item=image(e.label!,ngettext('Move the selected file to the Trash','Move the selected files to the Trash',n));
				item.sensitive=show&&parentWritable;break;
			}
			case 'delete':{
				if(!state.showDeleteAction)return null;
				const show=this.filesAreSelected;
				if(!show&&!force)return null;
				item=image(e.label!,ngettext('Permanently delete the selected file','Permanently delete the selected files',n));
				item.sensitive=show&&parentWritable;break;
			}
			case 'emptyTrash':
				if(!this.singleDirectoryToProcess||!this.singleFolder?.trash)return null;
				item=image(e.label!,e.tooltip);item.sensitive=(this.singleFolder.trashItemCount??0)>0;break;
			case 'removeFromRecent':
				if(!this.filesAreSelected||!this.current.recent)return null;
				item=image(e.label!,e.tooltip);break;
			case 'createFolder':case 'createDocument':{
				const parent=state.widget==='tree-view'&&this.filesAreSelected&&this.singleDirectoryToProcess?this.singleFolder!:this.current;
				if(parent.trashed)return null;
				// create-document has a NULL callback: its submenu acts
				item=fromEntry(e,action==='createDocument'?null:undefined);
				if(action==='createDocument')item.submenu=this.createDocumentSubmenu();
				item.sensitive=parent.writable&&!this.searchMode;break;
			}
			case 'cut':case 'copy':{
				const editable=state.focusedEditable;
				if(editable){
					item=makeItem('image',e.label!,action==='cut'?'Cut the selection':'Copy the selection',e.accel,{kind:'name',name:e.icon!},'editable-'+action);
					item.sensitive=action==='cut'?editable.canCut:editable.canCopy;break;
				}
				const show=this.filesAreSelected;
				if(!show&&!force)return null;
				item=image(e.label!,action==='cut'?ngettext('Prepare the selected file to be moved with a Paste command','Prepare the selected files to be moved with a Paste command',n):ngettext('Prepare the selected file to be copied with a Paste command','Prepare the selected files to be copied with a Paste command',n));
				item.sensitive=action==='cut'?show&&parentWritable:show;break;
			}
			case 'pasteIntoFolder':
				if(!(this.singleDirectoryToProcess&&this.filesAreSelected))return null;
				item=fromEntry(e);item.sensitive=state.canPaste&&this.singleFolder!.writable;break;
			case 'paste':{
				const editable=state.focusedEditable;
				if(editable){
					item=makeItem('image',e.label!,'Paste the clipboard',e.accel,{kind:'name',name:e.icon!},'editable-paste');
					item.sensitive=editable.canPaste&&!this.searchMode;break;
				}
				item=fromEntry(e);item.sensitive=state.canPaste&&this.current.writable&&!this.searchMode;break;
			}
			case 'pasteLink':
				if(state.focusedEditable)return null;
				item=fromEntry(e);item.sensitive=state.canPaste&&this.current.writable&&!this.searchMode;break;
			case 'mount':if(!state.device||state.device.mounted)return null;item=fromEntry(e);break;
			case 'unmount':if(!state.device||!state.device.mounted)return null;item=fromEntry(e);break;
			case 'eject':
				if(!state.device||!state.device.volume)return null;
				item=fromEntry(e);item.sensitive=state.device.canEject;item.label=state.device.ejectLabel;break;
			case 'properties':
				item=fromEntry(e);if(state.device)item.sensitive=state.device.mounted;break;
			default:item=fromEntry(e);
		}
		setId(item,e);menu.push(item);
		return item;
	}
	// thunar_action_manager_build_sendto_submenu
	private buildSendtoSubmenu():MenuNode[]{
		const submenu:MenuNode[]=[],n=this.nFilesToProcess,state=this.state;
		// every action manager widget has the ThunarWindow as toplevel
		if(this.nDirectoriesToProcess>0&&this.nDirectoriesToProcess===n&&state.hasShortcutSidepane){
			const e=actionManagerEntries.sendtoShortcuts;
			submenu.push(makeItem('image',n===1?'Side Pane (Add Bookmark)':'Side Pane (Add Bookmarks)',n===1?'Add the selected folder to the shortcuts side pane':'Add the selected folders to the shortcuts side pane',e.accel,{kind:'name',name:e.icon!},actionOf(e)));
		}
		if(!this.filesToProcess.some(file=>file.trashed)){
			const e=actionManagerEntries.sendtoDesktop;
			submenu.push(makeItem('image',n===1?'Desktop (Create Link)':'Desktop (Create Links)',n===1?'Create a link to the selected file on the desktop':'Create links to the selected files on the desktop',e.accel,{kind:'name',name:e.icon!},actionOf(e)));
		}
		appendSeparator(submenu);
		const sendTo=(name:string)=>n===1?`Send the selected file to "${name}"`:`Send the selected files to "${name}"`;
		for(const device of state.sendtoDevices??[])submenu.push(makeItem('image',device.name,sendTo(device.name),'',device.icon?{kind:'name',name:device.icon}:null,'sendto-device',device.id));
		appendSeparator(submenu);
		for(const app of state.sendtoApplications??[])submenu.push(makeItem('image',app.name,sendTo(app.name),'',{kind:'app',appId:app.id},'sendto-app',app.id));
		return submenu;
	}
	// thunar_action_manager_create_document_submenu_new and
	// thunar_action_manager_create_document_submenu_templates
	private createDocumentSubmenu():MenuNode[]{
		const submenu:MenuNode[]=[],state=this.state;
		if(!state.templates||state.templates.length===0){
			const item=makeItem('image',`No templates installed in\n"${state.templatesPath}"`,null,'',null);
			item.sensitive=false;submenu.push(item);
		}else{
			const menus=new Map<string,MenuNode[]>();
			for(const file of sortTemplates(state.templates)){
				const parent=menus.get(file.parentUri)??submenu;
				const item=makeItem('image',file.displayName,null,'',{kind:'file',uri:file.uri});
				if(file.directory){item.submenu=[];menus.set(file.uri,item.submenu)}
				else{item.action='create-document';item.arg=file.uri}
				parent.push(item);
			}
		}
		appendSeparator(submenu);
		submenu.push(makeItem('image','_Empty File',null,'',{kind:'name',name:'text-x-generic'},'create-document',null));
		if(state.templatesLimitReached){
			appendSeparator(submenu);
			submenu.push(makeItem('image',"The maximum number of templates was exceeded.\nAdjust 'misc-max-number-of-templates' if required.",null,'',{kind:'name',name:'dialog-warning'}));
		}
		return submenu;
	}
	// thunar_action_manager_build_application_submenu
	private buildApplicationSubmenu(applications:readonly MenuApplication[]):MenuNode[]{
		const submenu:MenuNode[]=[],n=this.nFilesToProcess;
		for(const app of applications)submenu.push(makeItem('image',app.name,n===1?`Use "${app.name}" to open the selected file`:`Use "${app.name}" to open the selected files`,'',{kind:'app',appId:app.id},'open-with-app',app.id));
		if(n===1){
			appendSeparator(submenu);this.appendMenuItem(submenu,'openWithOther',false);
			appendSeparator(submenu);this.appendMenuItem(submenu,'setDefaultApp',false);
		}
		return submenu;
	}
	// thunar_action_manager_append_open_section
	appendOpenSection(menu:MenuNode[],supportTabs:boolean,supportChangeDirectory:boolean,force:boolean):boolean{
		if(!this.filesAreSelected&&!force)return false;
		let applications=[...this.state.applications];
		const n=this.nFilesToProcess;
		if(this.filesAreAllExecutable){
			this.appendMenuItem(menu,'execute',false);
			if(n===1&&this.filesToProcess[0].desktopFile){appendSeparator(menu);this.appendMenuItem(menu,'editLauncher',false)}
		}else if(this.nDirectoriesToProcess>=1){
			if(supportChangeDirectory)this.appendMenuItem(menu,'open',false);
		}else if(applications.length){
			const e=actionManagerEntries.open,app=applications[0];
			const item=makeItem('image',`_Open With "${app.name}"`,n===1?`Use "${app.name}" to open the selected file`:`Use "${app.name}" to open the selected files`,e.accel,{kind:'app',appId:app.id},'open-with-app',app.id);
			setId(item,e);menu.push(item);
			// the default application leaves the Open With list
			applications=applications.slice(1);
		}else if(n>1){
			const item=makeItem('item','_Open With Default Applications','Open the selected files with the default applications','',null,'open');
			setId(item,actionManagerEntries.open);menu.push(item);
		}
		if(n===this.nDirectoriesToProcess&&this.nDirectoriesToProcess>=1){
			if(supportTabs)this.appendMenuItem(menu,'openInTab',false);
			this.appendMenuItem(menu,'openInWindow',false);
		}
		if(applications.length){
			appendSeparator(menu);
			const item=makeItem('item','Ope_n With','Choose another application with which to open the selected file','',null);
			setId(item,actionManagerEntries.openWithOther);
			item.submenu=this.buildApplicationSubmenu(applications);menu.push(item);
		}else if(n===1){
			this.appendMenuItem(menu,'openWithOther',false);
			appendSeparator(menu);
			this.appendMenuItem(menu,'setDefaultApp',false);
		}
		// active while searching and inside recent:///
		if(n>0&&(this.searchMode||this.current.recent)&&!this.filesToProcess[0].recent&&this.state.widget!=='tree-view'){
			appendSeparator(menu);this.appendMenuItem(menu,'openLocation',false);
		}
		return true;
	}
	// thunar_action_manager_append_custom_actions: the thunarx menu items
	// (thunar_gtk_menu_thunarx_menu_item_new) with their normalized ids
	appendCustomActions(menu:MenuNode[]):boolean{
		if(this.filesToProcess.length===0)return false;
		for(const item of this.state.customActions){
			const node=thunarxMenuItem(item);node.id=normalizePluginActionId(item.name);menu.push(node);
		}
		return this.state.customActions.length>0;
	}
}

// thunar_gtk_menu_thunarx_menu_item_new: a GtkImageMenuItem with the label
// as mnemonic, the tooltip and the icon, submenus recursively
function thunarxMenuItem(item:ThunarxMenuItem):MenuItem{
	const node=makeItem('image',item.label,item.tooltip,'',item.icon?{kind:'name',name:item.icon}:null);
	if(item.submenu)node.submenu=item.submenu.map(thunarxMenuItem);
	else{node.action='custom-action';node.arg=item.name}
	return node;
}

// thunar_file_compare_by_type over the templates: directories first,
// ancestors before descendants, siblings by display name
function sortTemplates(templates:readonly MenuTemplate[]):MenuTemplate[]{
	const hasPrefix=(file:string,prefix:string)=>file.startsWith(prefix.endsWith('/')?prefix:prefix+'/');
	const collate=(a:string,b:string)=>a<b?-1:a>b?1:0;
	const compare=(a:MenuTemplate,b:MenuTemplate):number=>{
		if(a.uri===b.uri)return 0;
		if(a.directory&&!b.directory)return -1;
		if(!a.directory&&b.directory)return 1;
		if(hasPrefix(b.uri,a.uri))return -1;
		if(hasPrefix(a.uri,b.uri))return 1;
		if(a.parentUri===b.parentUri)return collate(a.displayName,b.displayName);
		if(hasPrefix(b.uri,a.parentUri))return -1;
		if(hasPrefix(a.uri,b.parentUri))return 1;
		return 0;
	};
	// g_list_sort is a stable merge sort, as Array.prototype.sort
	return [...templates].sort(compare);
}

// ---------------------------------------------------------------------------
// ThunarMenu (thunar-menu.c)

export type ThunarMenuType='window'|'context-standard-view'|'context-location-buttons'|'context-tree-view'|'context-shortcuts-view';
// ThunarMenuSections (thunar-menu.h)
export const menuSection={
	createNewFiles:1<<0,open:1<<1,sendto:1<<2,copyPaste:1<<3,trashDelete:1<<4,emptyTrash:1<<5,customActions:1<<6,
	zoom:1<<7,properties:1<<8,cut:1<<9,duplicate:1<<10,makelink:1<<11,rename:1<<12,restore:1<<13,removeFromRecent:1<<14,mountable:1<<15,
} as const;
// the window side of a menu: the zoom items (thunar_window_append_menu_item)
export interface MenuWindowState {zoomLevel:number;zoomLevels:number}
export interface ThunarMenuOptions {
	type:ThunarMenuType;
	forceSectionOpen?:boolean;
	tabSupportDisabled?:boolean;
	changeDirectorySupportDisabled?:boolean;
	order:ContextMenuOrder;
	window:MenuWindowState|null;
}
export class ThunarMenuModel {
	readonly items:MenuNode[]=[];
	readonly manager:ActionManagerModel;
	readonly options:ThunarMenuOptions;
	constructor(manager:ActionManagerModel,options:ThunarMenuOptions){this.manager=manager;this.options=options}
	// thunar_menu_add_sections
	addSections(sections:number):boolean{
		const menu=this.items,mgr=this.manager,type=this.options.type;
		const force=type==='window'||type==='context-tree-view'||type==='context-shortcuts-view';
		const has=(section:number)=>(sections&section)!==0;
		let added:boolean;
		if(has(menuSection.createNewFiles)){
			added=mgr.appendMenuItem(menu,'createFolder',force)!==null;
			// no document creation for side pane views
			if(type!=='context-tree-view'&&type!=='context-shortcuts-view')added=mgr.appendMenuItem(menu,'createDocument',force)!==null||added;
			if(added)appendSeparator(menu);
		}
		if(has(menuSection.open)&&mgr.appendOpenSection(menu,!this.options.tabSupportDisabled,!this.options.changeDirectorySupportDisabled,this.options.forceSectionOpen===true))appendSeparator(menu);
		if(has(menuSection.sendto)&&mgr.appendMenuItem(menu,'sendtoMenu',false)!==null)appendSeparator(menu);
		added=false;
		if(has(menuSection.cut))added=mgr.appendMenuItem(menu,'cut',force)!==null||added;
		if(has(menuSection.copyPaste)){
			added=mgr.appendMenuItem(menu,'copy',force)!==null||added;
			const into=mgr.appendMenuItem(menu,'pasteIntoFolder',force)!==null;
			added=into||added;
			if(!added){
				added=mgr.appendMenuItem(menu,'paste',force)!==null||added;
				added=mgr.appendMenuItem(menu,'pasteLink',force)!==null||added;
			}
			if(type==='window'){
				added=mgr.appendMenuItem(menu,'paste',force)!==null||added;
				added=mgr.appendMenuItem(menu,'pasteLink',force)!==null||added;
			}
		}
		if(added)appendSeparator(menu);
		if(has(menuSection.trashDelete)){
			added=mgr.appendMenuItem(menu,'moveToTrash',force)!==null;
			added=mgr.appendMenuItem(menu,'delete',force)!==null||added;
			if(added)appendSeparator(menu);
		}
		if(has(menuSection.emptyTrash)&&mgr.appendMenuItem(menu,'emptyTrash',false)!==null)appendSeparator(menu);
		added=false;
		if(has(menuSection.duplicate))added=mgr.appendMenuItem(menu,'duplicate',force)!==null||added;
		if(has(menuSection.makelink))added=mgr.appendMenuItem(menu,'makeLink',force)!==null||added;
		if(has(menuSection.rename))added=mgr.appendMenuItem(menu,'rename',force)!==null||added;
		if(added)appendSeparator(menu);
		if(has(menuSection.restore)){
			added=mgr.appendMenuItem(menu,'restore',false)!==null;
			added=mgr.appendMenuItem(menu,'restoreShow',false)!==null||added;
			if(added)appendSeparator(menu);
		}
		if(has(menuSection.removeFromRecent)&&mgr.appendMenuItem(menu,'removeFromRecent',false)!==null)appendSeparator(menu);
		if(has(menuSection.customActions)&&mgr.appendCustomActions(menu))appendSeparator(menu);
		if(has(menuSection.mountable)){
			added=mgr.appendMenuItem(menu,'mount',false)!==null;
			added=mgr.appendMenuItem(menu,'unmount',false)!==null||added;
			added=mgr.appendMenuItem(menu,'eject',false)!==null||added;
			if(added)appendSeparator(menu);
		}
		if(has(menuSection.zoom)&&this.options.window){
			const window=this.options.window;
			const zoomIn=setId(fromEntry(windowEntries.zoomIn),windowEntries.zoomIn);zoomIn.sensitive=window.zoomLevel<window.zoomLevels-1;
			const zoomOut=setId(fromEntry(windowEntries.zoomOut),windowEntries.zoomOut);zoomOut.sensitive=window.zoomLevel>0;
			menu.push(zoomIn,zoomOut,setId(fromEntry(windowEntries.zoomReset),windowEntries.zoomReset));
			appendSeparator(menu);
		}
		if(has(menuSection.properties))mgr.appendMenuItem(menu,'properties',false);
		// right click context menus take the user order and visibility
		if(type!=='window')applyContextMenuOrder(menu,this.options.order);
		return true;
	}
}

// ---------------------------------------------------------------------------
// The context menus

// the view side of thunar_standard_view_append_menu_items
export interface StandardViewMenuState {
	sortColumn:string;
	sortOrder:'ascending'|'descending';
	foldersFirst:boolean;
	hiddenLast:boolean;
	// thunar_file_is_trashed (current directory)
	currentDirectoryTrashed:boolean;
	// a ThunarDetailsView adds its items (thunar_details_view_append_menu_items)
	detailsView:boolean;
	expandableFolders:boolean;
}
// thunar_standard_view_append_menu_items
export function standardViewAppendMenuItems(menu:MenuNode[],view:StandardViewMenuState):void{
	const e=standardViewEntries;
	const arrange=setId(fromEntry(e.arrangeItemsMenu,null),e.arrangeItemsMenu);
	const submenu:MenuNode[]=[];
	const radio=(entry:ActionEntry,active:boolean,column?:string)=>{const item=toggleFromEntry(entry,active);if(column)item.arg=column;submenu.push(item)};
	radio(e.sortByName,view.sortColumn==='THUNAR_COLUMN_NAME','THUNAR_COLUMN_NAME');
	radio(e.sortBySize,view.sortColumn==='THUNAR_COLUMN_SIZE','THUNAR_COLUMN_SIZE');
	radio(e.sortByType,view.sortColumn==='THUNAR_COLUMN_TYPE','THUNAR_COLUMN_TYPE');
	radio(e.sortByMtime,view.sortColumn==='THUNAR_COLUMN_DATE_MODIFIED','THUNAR_COLUMN_DATE_MODIFIED');
	if(view.currentDirectoryTrashed)radio(e.sortByDtime,view.sortColumn==='THUNAR_COLUMN_DATE_DELETED','THUNAR_COLUMN_DATE_DELETED');
	appendSeparator(submenu);
	radio(e.sortAscending,view.sortOrder==='ascending');
	radio(e.sortDescending,view.sortOrder==='descending');
	appendSeparator(submenu);
	radio(e.sortFoldersFirst,view.foldersFirst);
	radio(e.sortHiddenLast,view.hiddenLast);
	arrange.submenu=submenu;menu.push(arrange);
	if(view.detailsView){
		menu.push(setId(fromEntry(detailsViewEntries.configureColumns),detailsViewEntries.configureColumns));
		menu.push(setId(toggleFromEntry(detailsViewEntries.expandableFolders,view.expandableFolders),detailsViewEntries.expandableFolders));
	}
}
// thunar_standard_view_context_menu (thunar-standard-view.c:4526-4586)
export function standardViewContextMenu(manager:ActionManagerModel,view:StandardViewMenuState,order:ContextMenuOrder,window:MenuWindowState):MenuNode[]{
	const menu=new ThunarMenuModel(manager,{type:'context-standard-view',order,window});
	if(manager.state.selectedFiles.length){
		menu.addSections(menuSection.open|menuSection.sendto|menuSection.cut|menuSection.copyPaste|menuSection.trashDelete|menuSection.emptyTrash|menuSection.duplicate|menuSection.rename|menuSection.restore|menuSection.removeFromRecent|menuSection.customActions|menuSection.properties);
	}else{
		// right click on some empty space
		menu.addSections(menuSection.createNewFiles|menuSection.copyPaste|menuSection.emptyTrash|menuSection.customActions);
		standardViewAppendMenuItems(menu.items,view);
		appendSeparator(menu.items);
		menu.addSections(menuSection.zoom|menuSection.properties);
	}
	hideAccelLabels(menu.items);
	return menu.items;
}
// thunar_location_buttons_context_menu (thunar-location-buttons.c:1280-1333):
// the manager has the button's folder as current directory and selection
export function locationButtonsContextMenu(manager:ActionManagerModel,isCurrentDirectory:boolean,order:ContextMenuOrder):MenuNode[]{
	const menu=new ThunarMenuModel(manager,{type:'context-location-buttons',forceSectionOpen:true,changeDirectorySupportDisabled:isCurrentDirectory,order,window:null});
	if(isCurrentDirectory){
		menu.addSections(menuSection.open|menuSection.sendto);
		menu.addSections(menuSection.createNewFiles|menuSection.copyPaste|menuSection.emptyTrash|menuSection.customActions|menuSection.properties);
	}else menu.addSections(menuSection.open|menuSection.sendto|menuSection.copyPaste|menuSection.customActions|menuSection.properties);
	hideAccelLabels(menu.items);
	return menu.items;
}

// THUNAR_SHORTCUT_GROUP_* (thunar-shortcuts-model.h:79-98)
export type ShortcutGroup='places-header'|'places-computer'|'places-default'|'places-recent'|'places-trash'|'places-bookmarks'|'devices-header'|'devices-filesystem'|'devices-volumes'|'devices-mounts'|'network-header'|'network-default'|'network-mounts';
export interface ShortcutRowState {
	group:ShortcutGroup;
	// the shortcut's GFile, if it resolves to an existing ThunarFile
	file:MenuFile|null;
	location:string|null;
	device:MenuDevice|null;
}
// thunar_shortcuts_view_context_menu (thunar-shortcuts-view.c:1265-1405) for
// an item row; the manager was given the row's file (or device or location)
export function shortcutsViewContextMenu(manager:ActionManagerModel,row:ShortcutRowState,order:ContextMenuOrder):MenuNode[]{
	const menu=new ThunarMenuModel(manager,{type:'context-shortcuts-view',forceSectionOpen:true,order,window:null});
	const items=menu.items;
	const openItems=()=>{manager.appendMenuItem(items,'open',true);manager.appendMenuItem(items,'openInTab',true);manager.appendMenuItem(items,'openInWindow',true)};
	if(row.device&&!row.device.mounted){
		openItems();appendSeparator(items);
		menu.addSections(menuSection.mountable);menu.addSections(menuSection.properties);
	}else if(row.file){
		if(row.file.trash||row.file.uri.startsWith('computer:')||row.file.uri.startsWith('network:')){
			openItems();appendSeparator(items);
			menu.addSections(menuSection.emptyTrash);
		}else{
			menu.addSections(menuSection.open|menuSection.sendto);
			menu.addSections(menuSection.createNewFiles|menuSection.copyPaste|menuSection.customActions);
		}
		menu.addSections(menuSection.mountable);menu.addSections(menuSection.properties);
	}else if(row.location)openItems();
	if(row.group==='places-bookmarks'){
		appendSeparator(items);
		items.push(makeItem('image',shortcutsViewEntries.removeBookmark.label!,null,'',{kind:'name',name:'list-remove'},'remove-bookmark'));
		items.push(makeItem('item',shortcutsViewEntries.renameBookmark.label!,null,'',null,'rename-bookmark'));
	}
	hideAccelLabels(items);
	return items;
}
// a row of the shortcuts child model for the visibility menu
export interface ShortcutVisibilityRow {group:ShortcutGroup;name:string;visible:boolean;uri:string}
// thunar_shortcuts_view_context_menu_visibility (thunar-shortcuts-view.c:1181-1261):
// one item per header with a submenu of check items for the group's rows
export function shortcutsVisibilityMenu(rows:readonly ShortcutVisibilityRow[]):MenuNode[]{
	const menu:MenuNode[]=[];
	let mask:string|null=null,submenu:MenuNode[]=menu;
	for(const row of rows){
		if(row.group.endsWith('-header')){
			mask=row.group.slice(0,row.group.indexOf('-'));
			const item=makeItem('item',row.name,null,'',null);item.useUnderline=false;
			submenu=[];item.submenu=submenu;menu.push(item);
		}else if(mask!==null&&row.group.startsWith(mask+'-')){
			const item=makeItem('check',row.name,null,'',null,'shortcut-visibility',row.uri);
			item.useUnderline=false;item.active=row.visible;submenu.push(item);
		}
	}
	return menu;
}
// thunar_window_notebook_popup_menu (thunar-window.c:2860-2877): the menu
// has the window's accel group, so the accelerators show
export function notebookTabMenu():MenuNode[]{
	const e=windowEntries,menu:MenuNode[]=[];
	menu.push(fromEntry(e.newTab));appendSeparator(menu);
	menu.push(fromEntry(e.detachTab),fromEntry(e.switchPrevTab),fromEntry(e.switchNextTab));appendSeparator(menu);
	menu.push(fromEntry(e.closeTab));
	return menu;
}
// thunar_window_toolbar_popup_menu (thunar-window.c:6369-6386)
export function toolbarMenu(menubarVisible:boolean):MenuNode[]{
	return [fromEntry(windowEntries.configureToolbar),toggleFromEntry(windowEntries.viewMenubar,menubarVisible)];
}
// thunar_statusbar_context_menu (thunar-statusbar.c:249-277)
export function statusbarMenu(active:number):MenuNode[]{
	const e=statusBarEntries,menu:MenuNode[]=[];
	const toggle=(entry:ActionEntry,bit:number)=>{const item=toggleFromEntry(entry,(active&bit)!==0,'statusbar-toggle');item.arg=bit;menu.push(item);return item};
	toggle(e.displayName,statusBarInfo.displayName);
	toggle(e.size,statusBarInfo.size);
	const bytes=toggle(e.sizeInBytes,statusBarInfo.sizeInBytes);
	if((active&statusBarInfo.size)===0)bytes.sensitive=false;
	toggle(e.filetype,statusBarInfo.filetype);
	toggle(e.lastModified,statusBarInfo.lastModified);
	appendSeparator(menu);
	toggle(e.hiddenCount,statusBarInfo.hiddenCount);
	return menu;
}
// thunar_status_bar_info_toggle_bit
export const statusBarInfoToggleBit=(info:number,mask:number)=>(info^mask)>>>0;

// ---------------------------------------------------------------------------
// thunarx menu providers built into the wasm build: the in-tree custom
// actions (thunar-uca/) and thunar-wallpaper (twp-provider.c)

// ThunarUcaTypes (thunar-uca-model.h)
const ucaTypes={directories:1<<0,audioFiles:1<<1,imageFiles:1<<2,otherFiles:1<<3,textFiles:1<<4,videoFiles:1<<5} as const;
export interface UcaItem {
	uniqueId:string;name:string;submenu:string;description:string;icon:string;command:string;
	patterns:string[];range:string|null;types:number;multipleSelection:boolean;
}
const xmlText=(text:string)=>text.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&#(\d+);/g,(_m,n)=>String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi,(_m,n)=>String.fromCodePoint(parseInt(n,16))).replace(/&amp;/g,'&');
// thunar_uca_model_load_from_file: the <action> elements of uca.xml, the
// untranslated name and description (no xml:lang), and
// thunar_uca_model_update's derived fields; an action without a unique-id
// gets `generated` (upstream generates one and saves the file)
export function parseUcaXml(text:string,generated:(index:number)=>string=index=>'generated-'+index):UcaItem[]{
	const items:UcaItem[]=[];
	const actions=text.replace(/<!--[\s\S]*?-->/g,'').replace(/<!DOCTYPE[\s\S]*?\]>/,'').match(/<action>[\s\S]*?<\/action>/g)??[];
	actions.forEach((action,index)=>{
		const element=(name:string)=>{
			const match=action.match(new RegExp('<'+name+'(\\s[^>]*)?>([\\s\\S]*?)</'+name+'>|<'+name+'(\\s[^>]*)?/>','g'));
			for(const candidate of match??[]){
				if(/xml:lang=/.test(candidate.slice(0,candidate.indexOf('>'))))continue;
				const inner=candidate.match(/^<[^>]*>([\s\S]*?)<\/[^>]*>$/);
				return inner?xmlText(inner[1]):'';
			}
			return null;
		};
		const flag=(name:string)=>new RegExp('<'+name+'\\s*/>|<'+name+'>\\s*</'+name+'>').test(action);
		const command=element('command')??'';
		let types=0;
		if(flag('directories'))types|=ucaTypes.directories;
		if(flag('audio-files'))types|=ucaTypes.audioFiles;
		if(flag('image-files'))types|=ucaTypes.imageFiles;
		if(flag('other-files'))types|=ucaTypes.otherFiles;
		if(flag('text-files'))types|=ucaTypes.textFiles;
		if(flag('video-files'))types|=ucaTypes.videoFiles;
		const uniqueId=element('unique-id');
		items.push({
			uniqueId:uniqueId?uniqueId:generated(index),name:element('name')??'',submenu:element('submenu')??'',description:element('description')??'',
			icon:element('icon')??'',command,patterns:(element('patterns')??'*').split(';'),range:element('range'),types,
			multipleSelection:/%[FDNU]/.test(command),
		});
	});
	return items;
}
// types_from_mime_type (thunar-uca-model.c:982-1012)
function ucaTypesFromMimeType(mime:string|null):number{
	if(mime===null)return 0;
	if(mime==='inode/directory')return ucaTypes.directories;
	if(mime.startsWith('audio/'))return ucaTypes.audioFiles;
	if(mime.startsWith('image/'))return ucaTypes.imageFiles;
	if(mime.startsWith('text/'))return ucaTypes.textFiles;
	if(mime.startsWith('video/'))return ucaTypes.videoFiles;
	if(mime.startsWith('application/')){
		const sub=mime.slice(12);
		if(['javascript','x-awk','x-csh','xhtml+xml','xml'].includes(sub))return ucaTypes.textFiles;
		if(sub==='ogg')return ucaTypes.audioFiles;
	}
	return 0;
}
// g_pattern_match_simple: '*' and '?' wildcards over the whole name
export function patternMatchSimple(pattern:string,name:string):boolean{
	const chars=[...pattern],text=[...name];
	const match=(p:number,t:number):boolean=>{
		for(;p<chars.length;p++,t++){
			if(chars[p]==='*'){
				while(chars[p+1]==='*')p++;
				if(p+1===chars.length)return true;
				for(let i=t;i<=text.length;i++)if(match(p+1,i))return true;
				return false;
			}
			if(t>=text.length)return false;
			if(chars[p]!=='?'&&chars[p]!==text[t])return false;
		}
		return t===text.length;
	};
	return match(0,0);
}
// the ThunarxFileInfo the uca model matches: name and mime type
export interface UcaFile {name:string;mimeType:string|null;local:boolean}
// thunar_uca_model_match (thunar-uca-model.c:1033-1143): indices of the
// matching items
export function ucaModelMatch(items:readonly UcaItem[],files:readonly UcaFile[]):number[]{
	if(items.length===0)return [];
	// cannot handle non-local files
	if(files.some(file=>!file.local))return [];
	const n=files.length,typed=files.map(file=>({name:file.name,types:ucaTypesFromMimeType(file.mimeType)||ucaTypes.otherFiles}));
	const paths:number[]=[];
	items.forEach((item,i)=>{
		let upper=n,lower=n;
		if(item.range!==null){
			const split=item.range.indexOf('-');
			if(split>=0){lower=strtod(item.range.slice(0,split));upper=strtod(item.range.slice(split+1))}
		}
		if(n>upper||n<lower)return;
		if(!item.multipleSelection&&n>1)return;
		for(const file of typed){
			if((file.types&item.types)===0)return;
			if(!item.patterns.some(pattern=>patternMatchSimple(pattern,file.name)))return;
		}
		paths.push(i);
	});
	return paths;
}
// g_strtod truncated to gint, as the assignment to upper and lower does
const strtod=(text:string)=>{const value=parseFloat(text.trim());return Number.isFinite(value)?Math.trunc(value):0};
// thunar_uca_base_provider_get_file_menu_items (thunar-uca-base-provider.c:172-317)
// and _get_folder_menu_items: matches in reverse, each prepended, so the
// result is in model order; "submenu" paths become folder items
export function ucaFileMenuItems(items:readonly UcaItem[],files:readonly UcaFile[]):ThunarxMenuItem[]{
	const result:ThunarxMenuItem[]=[];
	const find=(path:string,list:ThunarxMenuItem[]):ThunarxMenuItem|undefined=>{
		for(const item of list){if(item.name===path&&item.submenu)return item;const inner=item.submenu&&find(path,item.submenu);if(inner)return inner}
		return undefined;
	};
	for(const index of ucaModelMatch(items,files).reverse()){
		const uca=items[index];
		let parent:ThunarxMenuItem|null=null;
		const parts=uca.submenu.split('/');
		if(uca.submenu==='')parts.length=0;
		for(let i=0;i<parts.length;i++){
			const path=parts.slice(0,i+1).join('/');
			const existing=find(path,result);
			if(existing){parent=existing;continue}
			const folder:ThunarxMenuItem={name:path,label:parts[i],tooltip:'',icon:'folder',submenu:[]};
			if(parent===null)result.unshift(folder);else parent.submenu!.unshift(folder);
			parent=folder;
		}
		const item:ThunarxMenuItem={name:THUNAR_UCA_ACTION_ID_PREFIX+uca.uniqueId,label:uca.name,tooltip:uca.description,icon:uca.icon||null};
		if(parent===null)result.unshift(item);else parent.submenu!.unshift(item);
	}
	return result;
}
// thunar_uca_base_provider_get_all_right_click_menu_items
export const ucaAllMenuItems=(items:readonly UcaItem[]):ThunarxMenuItem[]=>items.map(uca=>({name:THUNAR_UCA_ACTION_ID_PREFIX+uca.uniqueId,label:uca.name,tooltip:uca.description,icon:uca.icon}));
// twp_provider_get_file_menu_items (twp-provider.c:118-170): one local
// image of the listed types
export interface WallpaperFile {local:boolean;directory:boolean;mimeType:string|null;hasMimeType:(type:string)=>boolean}
export const TWP_SET_WALLPAPER='Twp_setwallpaper';
export function wallpaperFileMenuItems(files:readonly WallpaperFile[]):ThunarxMenuItem[]{
	if(files.length!==1)return [];
	const file=files[0];
	if(!file.local||file.directory)return [];
	const mime=file.mimeType??'';
	if(!mime.startsWith('image/')||!['image/avif','image/jpeg','image/jxl','image/png','image/webp','image/svg+xml','image/svg+xml-compressed'].some(type=>file.hasMimeType(type)))return [];
	return [{name:TWP_SET_WALLPAPER,label:'Set as wallpaper',tooltip:null,icon:'preferences-desktop-wallpaper'}];
}
// thunar_context_menu_order_model_get_plugin_actions: every provider's
// get_all_right_click_menu_items, normalized
export function pluginOrderItems(providers:readonly (readonly ThunarxMenuItem[])[]):ContextMenuOrderItem[]{
	return providers.flat().map(item=>({id:normalizePluginActionId(item.name),visibility:true}));
}

// ---------------------------------------------------------------------------
// what an activation the port cannot run yet reports, by action name
export const notPortedActions:Readonly<Record<string,string>>={
	'execute':'Executing files (thunar_action_manager_execute_files and thunar_file_execute from a window)',
	'edit-launcher':'The launcher editor (thunar_action_manager_action_edit_launcher, plugins/thunar-apr)',
	'open-location':'Open Item Location (search results, thunar_window_open_files_in_location)',
	'sendto-shortcuts':'Adding bookmarks (thunar_action_manager_action_add_shortcuts, thunar_shortcuts_model_add)',
	'sendto-desktop':'Send to Desktop (thunar_action_manager_action_sendto_desktop)',
	'sendto-device':'Sending files to a removable device (thunar_action_manager_action_sendto_device)',
	'sendto-app':'Send To handlers (thunar-sendto-model.c)',
	'make-link':'Make Link (thunar_action_manager_action_make_link)',
	'duplicate':'Duplicate (thunar_action_manager_action_duplicate)',
	'restore':'Restore from the trash (thunar_action_manager_action_restore)',
	'restore-show':'Restore from the trash (thunar_action_manager_action_restore_and_show)',
	'empty-trash':'Empty Trash from a window (thunar_action_manager_action_empty_trash)',
	'remove-from-recent':'Remove from Recent (thunar_action_manager_action_remove_from_recent)',
	'mount':'Mounting devices (thunar_action_manager_action_mount)',
	'unmount':'Unmounting devices (thunar_action_manager_action_unmount)',
	'eject':'Ejecting devices (thunar_action_manager_action_eject)',
	'custom-action':'Running custom actions (thunar_uca_base_provider_activated)',
	'configure-columns':'The column editor (thunar_column_order_editor_new_and_show)',
	'expandable-folders':'Expandable folders in the details view (thunar_details_view_toggle_expandable_folders)',
	'detach-tab':'Detach Tab (thunar_window_action_detach_tab)',
	'view-configure-toolbar':'The toolbar editor (thunar_window_action_show_toolbar_editor)',
	'remove-bookmark':'Removing bookmarks (thunar_shortcuts_model_remove)',
	'rename-bookmark':'Renaming bookmarks in place (thunar_shortcuts_view_rename_activated)',
	'editable-cut':'The location entry clipboard from a context menu',
	'editable-copy':'The location entry clipboard from a context menu',
	'editable-paste':'The location entry clipboard from a context menu',
	'set-wallpaper':'Set as wallpaper (plugins/thunar-wallpaper, twp_action_set_wallpaper)',
	'create-document-template':'Creating a document from a template (thunar_action_manager_action_create_document, thunar_dialogs_show_create)',
};
