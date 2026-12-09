// xfce4-panel e801d6e2, plugins/launcher/launcher.c, with the garcon 4.21.0
// GarconMenuItem file reader (garcon-menu-item.c garcon_menu_item_new,
// garcon_menu_item_reload_from_file) and garcon-gtk desktop actions
// (garcon-gtk-menu.c garcon_gtk_menu_item_activate_real) that it uses.
// GPL-2.0-or-later (launcher.c), LGPL-2.0-or-later (garcon).
// Worker side: items, xfconf properties, config directory, file monitor and
// launching. The view (launcher.view.ts) owns buttons, menus and pointer state.
import type { DesktopEntry, MenuTree, PlatformServices, Unsubscribe } from '../../../../vgtk/platform/index.ts';
import { parseDesktopFile, escapeValue, localeVariants, localeValue, stringValue, booleanValue, listValue } from '../../../../dom/desktopEntry.ts';
import type { PanelConfigValue, PanelProperties } from '../../panel-application.ts';
import { expandFieldCodes, execBatches, itemMarkup, shellParseArgv, uriFromPath, pathFromUri, uriIsValid } from './launcher-exec.ts';

// launcher.h LauncherArrowType
export enum LauncherArrow { Default, North, West, East, South, Internal }

// launcher.c:31 ARROW_BUTTON_SIZE, :32 MENU_POPUP_DELAY
export const arrowButtonSize=12;
export const menuPopupDelay=225;

// launcher_plugin_default_arrow_type (launcher.c:1374)
export function defaultArrowType(position:LauncherArrow,horizontal:boolean,rtl=false):LauncherArrow {
	if(position!==LauncherArrow.Default)return position;
	if(horizontal)return rtl?LauncherArrow.West:LauncherArrow.East;
	return rtl?LauncherArrow.North:LauncherArrow.South;
}

// launcher_plugin_size_changed (launcher.c:1256): plugin and arrow requests
export function sizeChanged(size:number,nrows:number,arrow:LauncherArrow,horizontal:boolean,visible:boolean) {
	const s=Math.trunc(size/nrows);
	let width=s,height=s,arrowWidth=-1,arrowHeight=-1;
	if(visible){
		if(arrow===LauncherArrow.North||arrow===LauncherArrow.South){arrowHeight=arrowButtonSize;if(!horizontal)height+=arrowButtonSize;}
		else if(arrow===LauncherArrow.East||arrow===LauncherArrow.West){arrowWidth=arrowButtonSize;if(horizontal)width+=arrowButtonSize;}
	}
	return {width,height,arrowWidth,arrowHeight};
}

// GarconMenuItemAction
export interface GarconAction {id:string;name:string;command:string;icon:string}

// the GarconMenuItem properties launcher.c and launcher-dialog.c read
export interface GarconItem {
	readonly serial:number;
	file:string;
	name:string;
	comment:string;
	genericName:string;
	icon:string;
	command:string;
	tryExec:string;
	path:string;
	terminal:boolean;
	noDisplay:boolean;
	startupNotify:boolean;
	hidden:boolean;
	actions:GarconAction[];
}

let itemSerial=0;

// garcon_menu_item_url_exec (garcon-menu-item.c:769): Type=Link support
function urlExec(url:string|undefined):string|undefined{
	if(url===undefined)return undefined;
	return 'xfce-open \''+url.replace(/%/g,'%%')+'\'';
}

// garcon_menu_item_new and garcon_menu_item_reload_from_file: Name plus Exec
// (or URL) are required; Type is not checked
export function garconItemFromText(file:string,text:string,locale:string):Omit<GarconItem,'serial'>|undefined{
	const desktop=parseDesktopFile(text),group='Desktop Entry';
	if(!desktop.groups.has(group))return undefined;
	const name=localeValue(desktop,group,'Name',locale);
	const command=stringValue(desktop,group,'Exec')??urlExec(stringValue(desktop,group,'URL'));
	if(name===undefined||command===undefined)return undefined;
	const actions:GarconAction[]=[];
	for(const id of listValue(desktop,group,'Actions')){
		if(!id)continue;
		const actionGroup='Desktop Action '+id;
		const actionName=localeValue(desktop,actionGroup,'Name',locale);
		const actionExec=stringValue(desktop,actionGroup,'Exec');
		if(actionName!==undefined&&actionExec!==undefined)actions.push({id,name:actionName,command:actionExec,icon:stringValue(desktop,actionGroup,'Icon')??''});
	}
	return {
		file,name,command,
		comment:localeValue(desktop,group,'Comment',locale)??'',
		genericName:localeValue(desktop,group,'GenericName',locale)??'',
		icon:stringValue(desktop,group,'Icon')??'',
		tryExec:stringValue(desktop,group,'TryExec')??'',
		path:stringValue(desktop,group,'Path')??'',
		terminal:booleanValue(desktop,group,'Terminal'),
		noDisplay:booleanValue(desktop,group,'NoDisplay'),
		startupNotify:booleanValue(desktop,group,'StartupNotify')||booleanValue(desktop,group,'X-KDE-StartupNotify'),
		hidden:booleanValue(desktop,group,'Hidden'),
		actions,
	};
}

export interface LauncherItemState {
	serial:number;name:string;comment:string;icon:string;
	// launcher-dialog.c launcher_dialog_items_set_item columns
	markup:string;dialogIcon:string;tooltip:string;uri:string;editable:boolean;
}
export interface LauncherPoolItem {uri:string;markup:string;icon:string;tooltip:string;name:string}
export interface LauncherState {
	items:LauncherItemState[];
	fallbackIcon:string;
	showLabel:boolean;disableTooltips:boolean;moveFirst:boolean;arrow:LauncherArrow;
	// the desktop actions launcher_plugin_add_desktop_actions put in the plugin menu
	actions:{id:string;name:string}[]|null;
	// bumped on each "items-changed" emission (launcher.c:332)
	itemsChanged:number;
}

export interface LauncherCallbacks {
	// g_object_notify "items": panel_properties_bind writes /items to xfconf
	save(items:string[]):Promise<void>;
	// the button, menu or dialog need to be redrawn
	changed():void;
	// xfce_dialog_show_error
	error(primary:string,secondary:string,dialog:boolean):void;
}

type Services=Pick<PlatformServices,'fs'|'garcon'|'icons'|'launcher'|'env'>;

// launcher.c:1012 properties[], in panel_properties_bind order
const boundProperties=['show-label','items','disable-tooltips','move-first','arrow-position'] as const;

const sameValue=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
let filenameCounter=0;

export class LauncherPlugin {
	private disableTooltips=false;
	private moveFirst=false;
	private showLabel=false;
	private arrowPosition=LauncherArrow.Default;
	private items:GarconItem[]=[];
	// vibeOS deviation: desktop ids that the menu pool did not contain yet are
	// kept in the saved list at their position. upstream drops them
	// (launcher.c:760), but the guest menu can be scanned before the
	// applications are mirrored, which would erase default launchers.
	private pending:{index:number;value:string}[]=[];
	private actionMenu:GarconAction[]|null=null;
	private itemsChanged=0;
	private saveTimeout:ReturnType<typeof setTimeout>|undefined;
	private monitor:Unsubscribe|undefined;
	private monitorSnapshot=new Map<string,string>();
	private monitorQueue:Promise<void>=Promise.resolve();
	private applied=new Map<string,PanelConfigValue|undefined>();
	private urls:string[][]=[];
	private disposed=false;
	readonly configDirectory:string;
	private readonly locale:string;

	// launcher_plugin_init (launcher.c:346) defaults, and the config
	// directory launcher_plugin_construct computes (launcher.c:1030):
	// xfce_resource_save_location (XFCE_RESOURCE_CONFIG, "xfce4/panel/launcher-N")
	constructor(private readonly services:Services,readonly id:number,private scale:number,private iconSize:number,private readonly callbacks:LauncherCallbacks){
		const env=services.env;
		this.configDirectory=(env.XDG_CONFIG_HOME||(env.HOME||'/')+'/.config').replace(/\/+$/,'')+'/xfce4/panel/launcher-'+id;
		this.locale=env.LC_ALL||env.LC_MESSAGES||env.LANG||'C';
	}

	// launcher_plugin_construct (launcher.c:1003). Plugin arguments are the
	// initial items panel-mutations.ts writes before the plugin starts.
	async construct(properties:PanelProperties):Promise<void>{
		for(const name of boundProperties){
			// panel_properties_bind only sets properties the channel has
			if(properties[name]===undefined)continue;
			this.applied.set(name,properties[name]);
			await this.setProperty(name,properties[name]);
		}
		if(!this.items.length&&properties.items===undefined)this.buttonUpdate();
		void this.startMonitor().catch(error=>console.error('Failed to start file monitor: '+String((error as Error)?.message??error)));
	}

	// the xfconf binding (xfconf-binding.c xfconf_g_property_channel_notify)
	// for every bound property whose stored value changed. A removed value
	// resets non-boxed properties to their default; items is boxed and stays.
	async updateProperties(properties:PanelProperties,scale:number,iconSize:number):Promise<void>{
		const resized=scale!==this.scale||iconSize!==this.iconSize;
		this.scale=scale;this.iconSize=iconSize;
		for(const name of boundProperties){
			const value=properties[name];
			if(sameValue(value,this.applied.get(name)))continue;
			this.applied.set(name,value);
			if(value===undefined&&name==='items')continue;
			// the binding blocks its own echo: our own save is not reapplied
			if(name==='items'&&sameValue(value,this.getItemsProperty()))continue;
			await this.setProperty(name,value);
		}
		if(resized)this.callbacks.changed();
	}

	// launcher_plugin_get_property (launcher.c:456) PROP_ITEMS: basenames for
	// files in the config directory, URIs for anything else
	getItemsProperty():string[]{
		const values=this.items.map(item=>this.hasPrefix(item.file)?item.file.slice(this.configDirectory.length+1):uriFromPath(item.file));
		for(const {index,value} of this.pending)values.splice(Math.min(index,values.length),0,value);
		return values;
	}

	get state(){return {disableTooltips:this.disableTooltips,moveFirst:this.moveFirst,showLabel:this.showLabel,arrowPosition:this.arrowPosition};}

	// launcher_plugin_set_property (launcher.c:815)
	async setProperty(name:string,value:PanelConfigValue|undefined):Promise<void>{
		// launcher_plugin_menu_destroy: the view rebuilds its menu on each change
		switch(name){
			case 'items':{
				const array=Array.isArray(value)?value:value===undefined?undefined:[value];
				if(array!==undefined)await this.itemsLoad(array);
				else{await this.itemsDeleteConfigs();this.items=[];this.pending=[];}
				this.itemsChanged++;
				this.buttonUpdate();
				this.buttonUpdateActionMenu();
				break;
			}
			case 'disable-tooltips':this.disableTooltips=value===true;break;
			case 'move-first':this.moveFirst=value===true;break;
			case 'show-label':this.showLabel=value===true;this.buttonUpdate();break;
			case 'arrow-position':{
				const position=typeof value==='number'&&Number.isInteger(value)&&value>=LauncherArrow.Default&&value<=LauncherArrow.Internal?value:LauncherArrow.Default;
				this.arrowPosition=position;
				break;
			}
			default:return;
		}
		this.callbacks.changed();
	}

	private hasPrefix(path:string):boolean{return path.startsWith(this.configDirectory+'/');}

	// launcher_plugin_item_changed (launcher.c:513): only the first item
	// changes the button and the action menu, any other one only the menu
	private itemChanged(item:GarconItem):void{
		if(this.items[0]===item){this.buttonUpdate();this.buttonUpdateActionMenu();}
		this.callbacks.changed();
	}

	// garcon_menu_item_new (garcon-menu-item.c:810)
	private async garconItemNew(file:string):Promise<GarconItem|undefined>{
		try{
			const text=new TextDecoder().decode(await this.services.fs.readFile(file));
			const data=garconItemFromText(file,text,this.locale);
			return data&&{serial:++itemSerial,...data};
		}catch{return undefined;}
	}

	// garcon_menu_item_reload: the same item object takes the new values
	private async garconItemReload(item:GarconItem):Promise<boolean>{
		try{
			const text=new TextDecoder().decode(await this.services.fs.readFile(item.file));
			const data=garconItemFromText(item.file,text,this.locale);
			if(!data)return false;
			Object.assign(item,data);
			return true;
		}catch{return false;}
	}

	private async exists(path:string):Promise<boolean>{
		try{await this.services.fs.stat(path);return true;}catch{return false;}
	}

	// launcher_plugin_item_duplicate (launcher.c:543): a G_KEY_FILE_NONE load
	// drops comments and other languages, then X-XFCE-Source is set
	private async itemDuplicate(source:string,destination:string):Promise<void>{
		const text=new TextDecoder().decode(await this.services.fs.readFile(source));
		const file=parseDesktopFile(text);
		if(file.errors.length||!file.groups.size)throw Error('Key file does not start with a group');
		let group=file.groups.get('Desktop Entry');
		if(!group){group={name:'Desktop Entry',values:new Map()};file.groups.set(group.name,group);}
		group.values.set('X-XFCE-Source',escapeValue(uriFromPath(source)));
		const languages=[...localeVariants(this.locale),'C'];
		const content=[...file.groups.values()].map(g=>'['+g.name+']\n'+[...g.values].filter(([key])=>{
			const match=/\[([^\]]+)\]$/.exec(key);
			return !match||languages.includes(match[1]);
		}).map(([key,value])=>key+'='+value+'\n').join('')).join('\n');
		await this.services.fs.writeFileAtomic(destination,new TextEncoder().encode(content));
	}

	// launcher_plugin_item_load (launcher.c:584)
	private async itemLoad(str:string,previous:GarconItem[]):Promise<{item?:GarconItem;desktopId:boolean;locationChanged:boolean}>{
		let source:string;
		let desktopId=false,locationChanged=false;
		if(str.startsWith('/')||uriIsValid(str)){
			// g_file_new_for_commandline_arg; garcon needs a native file
			const path=str.startsWith('/')?str:pathFromUri(str);
			if(path===undefined)return {desktopId,locationChanged};
			source=path;
			if(this.hasPrefix(source)){
				// nothing, we use the file below
			}else if(await this.exists(source)){
				const destination=await this.uniqueFilename();
				try{
					await this.itemDuplicate(source,destination);
					source=destination;
					locationChanged=true;
				}catch(error){
					// upstream warns and keeps the source: not editable, but it works
					console.warn('Failed to create duplicate of desktop file "'+source+'" to "'+destination+'": '+String((error as Error)?.message??error));
				}
			}else{
				console.warn('Failed to load desktop file "'+source+'". It will be removed from the configuration');
				return {desktopId,locationChanged};
			}
		}else{
			source=this.configDirectory+'/'+str;
			desktopId=true;
		}
		// reuse an item already in the launcher instead of reading the file again
		const index=previous.findIndex(item=>item.file===source);
		if(index>=0){const [item]=previous.splice(index,1);return {item,desktopId,locationChanged};}
		return {item:await this.garconItemNew(source),desktopId,locationChanged};
	}

	// launcher_plugin_items_delete_configs (launcher.c:688): stops at the first failure
	private async itemsDeleteConfigs(items=this.items):Promise<void>{
		for(const item of items){
			if(!this.hasPrefix(item.file))continue;
			try{await this.services.fs.unlink(item.file);}
			catch(error){console.warn('launcher-'+this.id+': Failed to cleanup the configuration: '+String((error as Error)?.message??error));return;}
		}
	}

	// Direct XDG lookup for a desktop ID before scanning the full garcon menu.
	// Checks XDG_DATA_HOME and XDG_DATA_DIRS in priority order in parallel.
	private async findDesktopFileById(desktopId: string): Promise<string | undefined> {
		if (!desktopId || desktopId.includes('/')) return undefined;
		const env = this.services.env;
		const dataHome = (env.XDG_DATA_HOME || (env.HOME || '/home/user') + '/.local/share').replace(/\/+$/, '');
		const dataDirs = (env.XDG_DATA_DIRS || '/usr/local/share:/usr/share')
			.split(':')
			.filter(Boolean)
			.map(dir => dir.replace(/\/+$/, ''));
		const dirs = [...new Set([dataHome, ...dataDirs])];
		const candidates = dirs.map(dir => dir + '/applications/' + desktopId);
		const hits = await Promise.all(candidates.map(async path => (await this.exists(path)) ? path : undefined));
		return hits.find(path => path !== undefined);
	}

	// launcher_plugin_items_load (launcher.c:718)
	async itemsLoad(array:readonly PanelConfigValue[]):Promise<void>{
		const items:GarconItem[]=[];
		const pending:{index:number;value:string}[]=[];
		let pool:Map<string,LauncherPoolEntry>|undefined;
		let itemsModified=false;
		// item_load takes reused items out of plugin->items, the rest is deleted below
		const previous=[...this.items];
		for(const value of array){
			const str=typeof value==='string'?value:undefined;
			if(str===undefined||!str.endsWith('.desktop'))continue;
			let {item,desktopId,locationChanged}=await this.itemLoad(str,previous);
			if(item===undefined){
				if(!desktopId)continue;
				itemsModified=true;
				const directPath=await this.findDesktopFileById(str);
				if(directPath){
					item=(await this.itemLoad(uriFromPath(directPath),previous)).item;
					item??=await this.garconItemNew(directPath);
				}
				if(item===undefined){
					pool??=await this.garconMenuPool();
					const poolItem=pool.get(str);
					if(poolItem){
						item=(await this.itemLoad(poolItem.uri,previous)).item;
						// not editable in the dialog, but it works
						item??=poolItem.item;
					}
				}
				if(item===undefined){pending.push({index:items.length,value:str});continue;}
			}else if(locationChanged)itemsModified=true;
			items.push(item);
		}
		await this.itemsDeleteConfigs(previous);
		this.items=items;
		this.pending=pending;
		if(itemsModified)this.saveDelayed();
	}

	// launcher_plugin_file_changed (launcher.c:910), for one changed file
	async fileChanged(file:string,event:'changes-done'|'deleted'|'created'):Promise<void>{
		if(!file.endsWith('.desktop'))return;
		const exists=await this.exists(file);
		let found=false,updatePlugin=false;
		for(const item of [...this.items]){
			if(item.file!==file)continue;
			found=true;
			if(exists){
				if(await this.garconItemReload(item))this.itemChanged(item);
				else console.error('Failed to reload menu item: '+file);
			}else{
				this.items=this.items.filter(other=>other!==item);
				updatePlugin=true;
			}
			break;
		}
		if(!found&&exists){
			const item=await this.garconItemNew(file);
			if(item){this.items.push(item);updatePlugin=true;}
		}
		void event;
		if(updatePlugin){
			this.buttonUpdate();
			this.buttonUpdateActionMenu();
			this.saveDelayed();
			this.itemsChanged++;
			this.callbacks.changed();
		}
	}

	// g_file_monitor_directory on the config directory: the guest watch only
	// says "something changed", so the listing is compared to name the
	// created, deleted and changed files
	private async listing():Promise<Map<string,string>>{
		const result=new Map<string,string>();
		try{
			for(const name of (await this.services.fs.readDir(this.configDirectory)).sort()){
				try{const info=await this.services.fs.stat(this.configDirectory+'/'+name);result.set(name,info.mtime+':'+info.size);}catch{/* gone again */}
			}
		}catch{/* no config directory yet */}
		return result;
	}
	private async startMonitor():Promise<void>{
		this.monitorSnapshot=await this.listing();
		if(this.disposed)return;
		try{
			this.monitor=this.services.fs.watch(this.configDirectory,()=>{
				this.monitorQueue=this.monitorQueue.then(()=>this.monitorChanged()).catch(error=>console.error(error));
			});
		}catch(error){console.error('Failed to start file monitor: '+String((error as Error)?.message??error));}
	}
	async monitorChanged():Promise<void>{
		if(this.disposed)return;
		const current=await this.listing();
		const previous=this.monitorSnapshot;
		this.monitorSnapshot=current;
		for(const [name] of previous)if(!current.has(name))await this.fileChanged(this.configDirectory+'/'+name,'deleted');
		for(const [name,stamp] of current){
			if(!previous.has(name))await this.fileChanged(this.configDirectory+'/'+name,'created');
			else if(previous.get(name)!==stamp)await this.fileChanged(this.configDirectory+'/'+name,'changes-done');
		}
	}

	// launcher_plugin_free_data (launcher.c:1095): a pending save still runs
	async freeData():Promise<void>{
		this.stopMonitor();
		if(this.saveTimeout!==undefined){clearTimeout(this.saveTimeout);this.saveTimeout=undefined;await this.saveDelayedTimeout();}
		this.dispose();
	}
	private stopMonitor():void{this.monitor?.();this.monitor=undefined;}

	// launcher_plugin_removed (launcher.c:1138)
	async removed():Promise<void>{
		if(!await this.exists(this.configDirectory))return;
		this.stopMonitor();
		await this.itemsDeleteConfigs();
		try{await this.services.fs.unlink(this.configDirectory);}
		catch(error){console.warn('launcher-'+this.id+': Failed to cleanup the configuration: '+String((error as Error)?.message??error));}
	}

	// launcher_plugin_remote_event (launcher.c:1171): the worker answers
	// "popup" with the view's menu state, "disable-tooltips" sets the property
	hasPopup():boolean{return this.items.length>=2;}

	// launcher_plugin_save_delayed_timeout (launcher.c:1211)
	async saveDelayedTimeout():Promise<void>{
		this.saveTimeout=undefined;
		const items=this.getItemsProperty();
		this.applied.set('items',items);
		await this.callbacks.save(items);
	}
	// launcher_plugin_save_delayed (launcher.c:1222): one second, low priority
	saveDelayed():void{
		if(this.saveTimeout!==undefined)clearTimeout(this.saveTimeout);
		this.saveTimeout=setTimeout(()=>void this.saveDelayedTimeout().catch(error=>console.error(error)),1000);
	}
	hasPendingSave():boolean{return this.saveTimeout!==undefined;}
	async flushSave():Promise<void>{
		if(this.saveTimeout===undefined)return;
		clearTimeout(this.saveTimeout);
		await this.saveDelayedTimeout();
	}

	// launcher_plugin_button_update (launcher.c:1782): the label, icon and
	// fallback icon are computed in snapshot(); upstream also invalidates
	// the cached tooltip icon and pixbuf here
	private buttonUpdate():void{}

	// launcher_plugin_button_update_action_menu (launcher.c:1885). An existing
	// action menu is destroyed and, as upstream, not rebuilt in the same call.
	private buttonUpdateActionMenu():void{
		const item=this.items[0];
		if(this.actionMenu)this.actionMenu=null;
		else if(item&&item.actions.length)this.actionMenu=[...item.actions];
	}

	// launcher_plugin_tooltip_icon and the image code of button_update and
	// menu_construct: absolute names are files, others theme icons
	private async icon(name:string,size:number,urls:string[]):Promise<string>{
		if(!name)return '';
		if(name.startsWith('/')){
			try{const url=await this.services.fs.openUrl(name);urls.push(url.releaseId);return url.url;}catch{return '';}
		}
		return (await this.services.icons.lookup(name,size,this.scale))?.url??'';
	}

	// launcher_plugin_item_is_editable (launcher.c:2749)
	async itemIsEditable(item:GarconItem):Promise<boolean>{
		if(!this.hasPrefix(item.file))return false;
		try{const info=await this.services.fs.stat(item.file);return info.readonly!==true;}catch{return false;}
	}

	async snapshot():Promise<LauncherState>{
		const urls:string[]=[];
		const items:LauncherItemState[]=await Promise.all(this.items.map(async item=>{
			const iconPromise=this.icon(item.icon,this.iconSize,urls);
			const [icon,dialogIcon,editable]=await Promise.all([
				iconPromise,
				// GTK_ICON_SIZE_DND
				this.iconSize===32?iconPromise:this.icon(item.icon,32,urls),
				this.itemIsEditable(item),
			]);
			return {
				serial:item.serial,name:item.name,comment:item.comment,
				icon,
				markup:itemMarkup(item.name,item.comment),
				dialogIcon,
				tooltip:item.file,uri:uriFromPath(item.file),editable,
			};
		}));
		// keep the previous generation alive until the view has the new one
		this.urls.push(urls);
		while(this.urls.length>2)for(const id of this.urls.shift()!)this.services.fs.releaseUrl(id);
		return {
			items,fallbackIcon:items.length?'':await this.icon('org.xfce.panel.launcher',this.iconSize,urls),
			showLabel:this.showLabel,disableTooltips:this.disableTooltips,moveFirst:this.moveFirst,arrow:this.arrowPosition,
			actions:this.actionMenu?.map(action=>({id:action.id,name:action.name}))??null,
			itemsChanged:this.itemsChanged,
		};
	}

	private itemBySerial(serial:number):GarconItem|undefined{return this.items.find(item=>item.serial===serial);}

	// g_find_program_in_path ("xfce-open") for the terminal prefix
	private async terminalOpener():Promise<string>{
		const path=this.services.env.PATH??'/bin:/usr/bin:.';
		const hits=await Promise.all(path.split(':').map(async dir=>{
			try{
				const info=await this.services.fs.stat((dir||'.')+'/xfce-open');
				return !info.directory&&info.executable!==false;
			}catch{return false;}
		}));
		return hits.some(Boolean)?'xfce-open':'exo-open';
	}

	// xfce_spawn with the item path as working directory; the Broadway
	// build has -Dstartup-notification=disabled, so StartupNotify is unused
	private async spawn(item:GarconItem,command:string):Promise<boolean>{
		let argv:string[];
		try{argv=shellParseArgv(command);}
		catch(error){this.callbacks.error('Failed to execute command "'+command+'".',String((error as Error).message),false);return false;}
		let cwd:string|undefined=item.path||undefined;
		if(cwd!==undefined){
			let directory=false;
			try{directory=(await this.services.fs.stat(cwd)).directory;}catch{/* missing */}
			if(!directory){console.warn('Working directory "'+cwd+'" does not exist. It won\'t be used when spawning "'+argv[0]+'".');cwd=undefined;}
		}
		try{await this.services.launcher.spawn(argv,{cwd});return true;}
		catch(error){this.callbacks.error('Failed to execute command "'+command+'".',String((error as Error)?.message??error),false);return false;}
	}

	// launcher_plugin_item_exec_on_screen (launcher.c:2450)
	private async itemExecOnScreen(item:GarconItem,uriList:readonly string[]):Promise<boolean>{
		if(!item.command)return false;
		const command=expandFieldCodes(item.command,{uriList,icon:item.icon,name:item.name,uri:uriFromPath(item.file),requiresTerminal:item.terminal,terminalOpener:await this.terminalOpener()});
		return this.spawn(item,command);
	}

	// launcher_plugin_item_exec (launcher.c:2505): break on the first error
	async itemExec(item:GarconItem,uriList:readonly string[]=[]):Promise<void>{
		if(!item.command)return;
		for(const batch of execBatches(item.command,uriList))
			if(!await this.itemExecOnScreen(item,batch))break;
	}

	// launcher_plugin_item_exec_from_clipboard (launcher.c:2544): upstream
	// reads the PRIMARY, then the CLIPBOARD text, frees it and runs nothing
	itemExecFromClipboard(_item:GarconItem):void{}

	// launcher_plugin_button_release_event (launcher.c:1971), after the view
	// checked the pointer is inside the button and no arrow is inside it
	async buttonRelease(button:number):Promise<void>{
		const item=this.items[0];
		if(!item)return;
		if(button===1)await this.itemExec(item);
		else if(button===2)this.itemExecFromClipboard(item);
	}

	// launcher_plugin_menu_item_activate (launcher.c:1474)
	async menuItemActivate(serial:number,button:number):Promise<void>{
		const item=this.itemBySerial(serial);
		if(!item)return;
		if(button===2)this.itemExecFromClipboard(item);
		else await this.itemExec(item);
		// move-first only reorders the list in memory, it is not saved
		if(this.moveFirst){
			this.items=[item,...this.items.filter(other=>other!==item)];
			this.buttonUpdate();
			this.callbacks.changed();
		}
	}

	// launcher_plugin_button_drag_data_received (launcher.c:2034) and
	// launcher_plugin_menu_item_drag_data_received (launcher.c:1523)
	async drop(serial:number|undefined,uris:readonly string[]):Promise<void>{
		const item=serial===undefined?this.items[0]:this.itemBySerial(serial);
		if(!item||!uris.length)return;
		if(serial===undefined&&this.arrowPosition===LauncherArrow.Internal&&this.items.length>=2)return;
		await this.itemExec(item,uris);
	}

	// garcon_gtk_menu_item_activate_real (garcon-gtk-menu.c:383) for a desktop
	// action in the plugin menu: no URIs, the item's icon, name and file
	async actionActivate(id:string):Promise<void>{
		const item=this.items[0];
		const action=this.actionMenu?.find(action=>action.id===id);
		if(!item||!action||!action.command)return;
		const command=expandFieldCodes(action.command,{uriList:[],icon:item.icon,name:item.name,uri:uriFromPath(item.file),requiresTerminal:item.terminal,terminalOpener:await this.terminalOpener()});
		await this.spawn(item,command);
	}

	// launcher_plugin_unique_filename (launcher.c:2651): creates the directory
	async uniqueFilename():Promise<string>{
		await this.services.fs.mkdir(this.configDirectory,true);
		return this.configDirectory+'/'+Math.trunc(Date.now()/1000)+String(++filenameCounter)+'.desktop';
	}

	// launcher_plugin_garcon_menu_pool (launcher.c:2712)
	async garconMenuPool():Promise<Map<string,LauncherPoolEntry>>{
		const pool=new Map<string,LauncherPoolEntry>();
		let menu:MenuTree;
		try{menu=await this.services.garcon.load();}
		catch(error){console.warn('Failed to load the applications menu: '+String((error as Error)?.message??error)+'.');return pool;}
		const add=(tree:MenuTree)=>{
			for(const node of tree.children){
				if(node.kind!=='item'||pool.has(node.entry.id))continue;
				pool.set(node.entry.id,poolEntry(node.entry));
			}
			for(const node of tree.children)if(node.kind==='menu')add(node);
		};
		add(menu);
		return pool;
	}

	// launcher_dialog_add_populate_model_idle (launcher-dialog.c:191) rows
	async poolRows():Promise<LauncherPoolItem[]>{
		const urls:string[]=[];
		const entries=[...(await this.garconMenuPool()).values()];
		const rows:LauncherPoolItem[]=await Promise.all(entries.map(async entry=>{
			const item=entry.item;
			return {uri:entry.uri,name:item.name,markup:itemMarkup(item.name,item.comment),icon:await this.icon(item.icon,32,urls),tooltip:item.file};
		}));
		this.urls.push(urls);
		return rows;
	}

	// launcher_dialog_tree_save (launcher-dialog.c:441): g_object_set "items"
	// with the dialog's URIs; the dialog's own items-changed handler is
	// blocked, so the counter does not move for this change
	async setItemsFromDialog(uris:readonly string[]):Promise<void>{
		await this.itemsLoad(uris);
		this.buttonUpdate();
		this.buttonUpdateActionMenu();
		const items=this.getItemsProperty();
		this.applied.set('items',items);
		await this.callbacks.save(items);
		this.callbacks.changed();
	}

	// launcher_dialog_item_desktop_item_edit (launcher-dialog.c:578)
	async desktopItemEdit(type:'Application'|'Link'|undefined,uri:string|undefined):Promise<void>{
		let command:string;
		if(uri!==undefined)command='xfce-desktop-item-edit \''+uri+'\'';
		else command='xfce-desktop-item-edit -t '+type+' -c \''+await this.uniqueFilename()+'\'';
		// xfce_spawn_command_line (screen, command, FALSE, FALSE, TRUE)
		try{await this.services.launcher.spawn(shellParseArgv(command));}
		catch(error){this.callbacks.error('Failed to open desktop item editor',String((error as Error)?.message??error),true);}
	}

	// launcher_dialog_tree_drag_data_received (launcher-dialog.c:480): the
	// .desktop URIs garcon_menu_item_new_for_uri reads
	async resolveUris(uris:readonly string[]):Promise<LauncherPoolItem[]>{
		const rows:LauncherPoolItem[]=[];
		const urls:string[]=[];
		for(const uri of uris){
			if(!uri.endsWith('.desktop'))continue;
			const path=pathFromUri(uri);
			const item=path===undefined?undefined:await this.garconItemNew(path);
			if(!item)continue;
			rows.push({uri:uriFromPath(item.file),name:item.name,markup:itemMarkup(item.name,item.comment),icon:await this.icon(item.icon,32,urls),tooltip:item.file});
		}
		this.urls.push(urls);
		return rows;
	}

	// the view's plugin-event messages; the result is the reply to send
	async handleEvent(event:string,value:unknown):Promise<{type:string;payload:Record<string,unknown>}|undefined>{
		const json=()=>{try{return JSON.parse(String(value)) as unknown;}catch{return undefined;}};
		const strings=(list:unknown):list is string[]=>Array.isArray(list)&&list.every(entry=>typeof entry==='string');
		switch(event){
			case 'release':await this.buttonRelease(Number(value));return;
			case 'menu-activate':{
				const args=json();
				if(Array.isArray(args)&&typeof args[0]==='number'&&typeof args[1]==='number')await this.menuItemActivate(args[0],args[1]);
				return;
			}
			case 'drop':{
				const args=json();
				if(Array.isArray(args)&&(args[0]===null||typeof args[0]==='number')&&strings(args[1]))await this.drop(args[0]??undefined,args[1]);
				return;
			}
			case 'action':if(typeof value==='string')await this.actionActivate(value);return;
			case 'dialog-items':{const uris=json();if(strings(uris))await this.setItemsFromDialog(uris);return;}
			case 'dialog-edit':if(typeof value==='string')await this.desktopItemEdit(undefined,value);return;
			case 'dialog-new':if(value==='Application'||value==='Link')await this.desktopItemEdit(value,undefined);return;
			case 'dialog-pool':return {type:'launcher-pool',payload:{id:this.id,rows:await this.poolRows()}};
			case 'dialog-resolve':{
				const args=json();
				if(Array.isArray(args)&&strings(args[0])&&typeof args[1]==='number')
					return {type:'launcher-resolved',payload:{id:this.id,rows:await this.resolveUris(args[0]),position:args[1]}};
				return;
			}
			case 'dialog-icons':{
				const icons:Record<string,string>={};
				const names=['go-up-symbolic','go-down-symbolic','list-add-symbolic','list-remove-symbolic','document-edit-symbolic','document-new-symbolic','applications-internet-symbolic'];
				const resolved=await Promise.all(names.map(async name=>[name,(await this.services.icons.lookup(name,16,this.scale,{symbolic:true}))?.url??''] as const));
				for(const [name,url] of resolved)icons[name]=url;
				return {type:'launcher-icons',payload:{id:this.id,icons}};
			}
		}
		return;
	}

	dispose():void{
		this.disposed=true;
		this.stopMonitor();
		if(this.saveTimeout!==undefined){clearTimeout(this.saveTimeout);this.saveTimeout=undefined;}
		for(const generation of this.urls)for(const id of generation)this.services.fs.releaseUrl(id);
		this.urls=[];
	}
}

export interface LauncherPoolEntry {uri:string;item:GarconItem}
function poolEntry(entry:DesktopEntry):LauncherPoolEntry{
	return {uri:uriFromPath(entry.path),item:{
		serial:++itemSerial,file:entry.path,name:entry.name,comment:entry.comment??'',genericName:entry.genericName??'',
		icon:entry.icon??'',command:entry.exec??'',tryExec:entry.tryExec??'',path:entry.pathDirectory??'',
		terminal:entry.terminal===true,noDisplay:entry.noDisplay===true,startupNotify:entry.startupNotify===true,hidden:entry.hidden===true,
		actions:(entry.actions??[]).map(action=>({id:action.id,name:action.name,command:action.exec,icon:action.icon??''})),
	}};
}
