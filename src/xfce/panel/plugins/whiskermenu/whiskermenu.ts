// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/plugin.cpp, with the worker
// halves of profile.cpp (init_fallback), page.cpp (the launcher actions of
// the context menu) and window.cpp (the saves of hide).
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// Linked into the wasm xfce4-panel as an internal plugin
// (build-xfce-panel-wasm.sh: whiskermenu_xfce_panel_module_construct). The
// worker owns settings, garcon, search and every spawn; the view owns the
// panel button and the menu window (whiskermenu.view.ts).
import type {PlatformServices} from '../../../../vgtk/platform/index.ts';
import {shellParseArgv} from '../launcher/launcher-exec.ts';
import {ApplicationsModel,LoadStatus} from './applications-page.ts';
import type {CategoryRow} from './category.ts';
import {CommandStatus} from './command.ts';
import type {ElementContext,ElementIcon,Element} from './element.ts';
import {Launcher} from './launcher.ts';
import {Query} from './query.ts';
import {RunAction} from './run-action.ts';
import type {SearchAction} from './search-action.ts';
import {SearchModel} from './search-page.ts';
import {Commands,Settings,type SettingsPlugin} from './settings.ts';
import type {SettingValue} from './settings-values.ts';
import type {WhiskerListState,WhiskerMenuData,WhiskerMessage,WhiskerRow,WhiskerSearchRow,WhiskerSettingsData,WhiskerState} from './whiskermenu-types.ts';
import {rcSimpleOpen,resourceDirs,resourceLookup,resourceSaveLocation,userDesktopDir} from './whisker-util.ts';

export const PLUGIN_WEBSITE='https://docs.xfce.org/panel-plugins/xfce4-whiskermenu-plugin';
// Window::Position
export enum WindowPosition { PositionAtButton, PositionAtCursor, PositionAtCenter }

export type WhiskerServices=Pick<PlatformServices,'fs'|'garcon'|'icons'|'launcher'|'env'|'bus'>;
export interface WhiskerMetrics {size:number;nrows:number;iconSize:number;mode:number}

// the settings the view may write, by WhiskerSettingsData key
const writable:Record<string,(s:Settings,v:unknown)=>void>={
	launcherShowName:(s,v)=>s.launcherShowNameSetting.assign(v===true),
	launcherShowDescription:(s,v)=>s.launcherShowDescriptionSetting.assign(v===true),
	launcherShowTooltip:(s,v)=>s.launcherShowTooltip.assign(v===true),
	launcherIconSize:(s,v)=>s.launcherIconSize.assign(Number(v)),
	categoryHoverActivate:(s,v)=>s.categoryHoverActivate.assign(v===true),
	categoryShowName:(s,v)=>s.categoryShowName.assign(v===true),
	sortCategories:(s,v)=>s.sortCategories.assign(v===true),
	categoryIconSize:(s,v)=>s.categoryIconSize.assign(Number(v)),
	viewMode:(s,v)=>s.viewModeSetting.assign(Number(v)),
	defaultCategory:(s,v)=>s.defaultCategory.assign(Number(v)),
	recentItemsMax:(s,v)=>s.recentItemsMax.assign(Number(v)),
	favoritesInRecent:(s,v)=>s.favoritesInRecent.assign(v===true),
	positionProfileAlternate:(s,v)=>s.positionProfileAlternate.assign(v===true),
	positionSearchAlternate:(s,v)=>s.positionSearchAlternate.assign(v===true),
	positionCommandsAlternate:(s,v)=>s.positionCommandsAlternate.assign(v===true),
	positionCategoriesAlternate:(s,v)=>s.positionCategoriesAlternate.assign(v===true),
	positionCategoriesHorizontal:(s,v)=>s.positionCategoriesHorizontal.assign(v===true),
	stayOnFocusOut:(s,v)=>s.stayOnFocusOut.assign(v===true),
	profileShape:(s,v)=>s.profileShape.assign(Number(v)),
	confirmSessionCommand:(s,v)=>s.confirmSessionCommand.assign(v===true),
	menuWidth:(s,v)=>s.menuWidth.assign(Number(v)),
	menuHeight:(s,v)=>s.menuHeight.assign(Number(v)),
	menuOpacity:(s,v)=>s.menuOpacity.assign(Number(v)),
	buttonSingleRow:(s,v)=>s.buttonSingleRow.assign(v===true),
};

export class WhiskerMenuPlugin implements SettingsPlugin {
	readonly settings:Settings;
	readonly applications:ApplicationsModel;
	private readonly runAction:RunAction;
	private readonly search:SearchModel;
	private readonly ctx:ElementContext;
	private metrics:WhiskerMetrics={size:48,nrows:1,iconSize:16,mode:0};
	private constructed=false;
	private disposed=false;
	private buttonIcon='';
	private fileIcon=false;
	private profile={username:'',picture:''};
	private profilePath='';
	private pictureRelease:string|null=null;
	private menu:WhiskerMenuData|null=null;
	private menuTask:Promise<void>=Promise.resolve();
	private iconSizes={launcher:-2,category:-2};
	private confirmSerial=0;
	private readonly confirms=new Map<number,(accept:boolean)=>void>();
	private readonly subscriptions:(()=>void)[]=[];
	private serial=0;
	constructor(private readonly services:WhiskerServices,readonly id:number,
		private readonly send:(message:WhiskerMessage)=>void,
		private readonly stateChanged:()=>void,
		private readonly writeProperty:(property:string,value:boolean|number|string|string[]|null,signature:string)=>Promise<void>,
		private readonly scale=1,private readonly rtl=false){
		this.settings=new Settings(this,rtl);
		this.runAction=new RunAction(this.settings,rtl);
		this.search=new SearchModel(this.settings,this.runAction);
		this.ctx={
			services,
			error:(primary,secondary)=>this.send({kind:'error',primary,secondary}),
			confirm:request=>new Promise<boolean>(resolve=>{
				const serial=++this.confirmSerial;
				this.confirms.set(serial,resolve);
				this.send({kind:'confirm',serial,...request});
			}),
		};
		this.applications=new ApplicationsModel({
			services,rtl,
			settings:()=>({launcherShowName:this.settings.launcherShowName,launcherShowDescription:this.settings.launcherShowDescription,
				viewMode:this.settings.viewMode,customMenuFile:this.settings.customMenuFile.value,sortCategories:this.settings.sortCategories.value}),
			contents:loaded=>this.loadContents(loaded),
		});
	}

	// Plugin::Plugin up to the window: settings, migration, button icon, profile
	async init(properties:Record<string,SettingValue>,metrics:WhiskerMetrics):Promise<void>{
		const {fs,env}=this.services;
		this.metrics=metrics;
		// load default settings
		this.settings.loadRc(await rcSimpleOpen(fs,await resourceLookup(fs,env,'config','xfce4/whiskermenu/defaults.rc')),true);
		const rcName='xfce4/panel/whiskermenu-'+this.id+'.rc';
		const rcFile=await resourceLookup(fs,env,'config',rcName);
		const saveFile=await resourceSaveLocation(fs,env,'config',rcName,false);
		if(rcFile!==saveFile)this.settings.loadRc(await rcSimpleOpen(fs,rcFile),true);
		// load user settings
		this.settings.loadBase({
			set:(property,value,signature)=>this.writeProperty(property,value,signature),
			reset:(property,recursive)=>this.writeProperty(property,null,recursive?'reset-recursive':'reset'),
		},properties);
		// migrate old user settings if they exist
		const old=await rcSimpleOpen(fs,saveFile);
		if(old){
			this.settings.loadRc(old,false);
			try{await fs.unlink(saveFile);}catch{/* g_remove result is ignored */}
		}
		// switch to new icon only if theme is missing old icon
		if(this.settings.buttonIconName.equals('xfce4-whiskermenu')&&!await this.services.icons.lookup('xfce4-whiskermenu',16))
			this.settings.buttonIconName.assign('org.xfce.panel.whiskermenu');
		for(const command of this.settings.command){
			await command.resolveIcon(this.services.icons);
			await command.check(this.ctx);
		}
		await this.iconChanged();
		await this.initFallback();
		this.constructed=true;
		// Window::Window loads the applications
		this.loadApplications();
		this.subscriptions.push(this.services.garcon.subscribe(()=>this.invalidate()));
		this.subscriptions.push(this.services.icons.subscribe(()=>{this.invalidate();void this.iconChanged().then(()=>this.stateChanged());}));
	}

	// the panel worker reload: a fresh channel snapshot and panel metrics
	async update(properties:Record<string,SettingValue>,metrics:WhiskerMetrics):Promise<void>{
		const resize=metrics.iconSize!==this.metrics.iconSize||metrics.nrows!==this.metrics.nrows;
		this.metrics=metrics;
		this.settings.update(properties);
		if(resize)await this.iconChanged();
		await this.checkCommands();
		await this.checkIconSizes();
	}

	async snapshot():Promise<WhiskerState>{
		const s=this.settings;
		const lookup=async(name:string,size:number)=>(await this.services.icons.lookup(name,size,this.scale))?.url??'';
		const commands=await Promise.all(s.command.map(async command=>({
			iconName:command.getIcon(),icon:await lookup(command.getIcon(),24),menuIcon:await lookup(command.getIcon(),16),
			text:command.getText(),tooltip:command.getTooltip(),command:command.get(),shown:command.getShown(),valid:command.getStatus()===CommandStatus.Valid,
			confirm:command.getConfirmQuestion()!==null&&command.getConfirmStatus()!==null?{question:command.getConfirmQuestion()!,status:command.getConfirmStatus()!}:null,
		})));
		return {buttonIcon:this.buttonIcon,fileIcon:this.fileIcon,buttonTitleDefault:s.buttonTitleDefault,
			settings:this.settingsData(),commands,profile:{...this.profile},
			iconSizes:{launcher:s.launcherIconSize.getSize(),category:s.categoryIconSize.getSize()}};
	}
	private settingsData():WhiskerSettingsData{
		const s=this.settings;
		return {
			buttonTitle:s.buttonTitle.value,buttonIconName:s.buttonIconName.value,buttonTitleVisible:s.buttonTitleVisible.value,
			buttonIconVisible:s.buttonIconVisible.value,buttonSingleRow:s.buttonSingleRow.value,
			launcherShowName:s.launcherShowName,launcherShowDescription:s.launcherShowDescription,launcherShowTooltip:s.launcherShowTooltip.value,
			launcherIconSize:s.launcherIconSize.value,categoryHoverActivate:s.categoryHoverActivate.value,categoryShowName:s.categoryShowName.value,
			sortCategories:s.sortCategories.value,categoryIconSize:s.categoryIconSize.value,viewMode:s.viewMode,defaultCategory:s.defaultCategory.value,
			recentItemsMax:s.recentItemsMax.value,favoritesInRecent:s.favoritesInRecent.value,
			positionProfileAlternate:s.positionProfileAlternate.value,positionSearchAlternate:s.positionSearchAlternate.value,
			positionCommandsAlternate:s.positionCommandsAlternate.value,positionCategoriesAlternate:s.positionCategoriesAlternate.value,
			positionCategoriesHorizontal:s.positionCategoriesHorizontal.value,stayOnFocusOut:s.stayOnFocusOut.value,
			profileShape:s.profileShape.value,confirmSessionCommand:s.confirmSessionCommand.value,
			menuWidth:s.menuWidth.value,menuHeight:s.menuHeight.value,menuOpacity:s.menuOpacity.value,customMenuFile:s.customMenuFile.value,
			searchActions:s.searchActions.values().map(a=>({name:a.getName(),pattern:a.getPattern(),command:a.getCommand(),regex:a.getIsRegex()})),
		};
	}

	// Plugin::get_button_style
	getButtonStyle():number{return (this.settings.buttonIconVisible.value?1:0)|(this.settings.buttonTitleVisible.value?2:0);}

	// Plugin::reload_button
	reloadButton():void{
		if(!this.constructed)return;
		this.settings.preventInvalid();
		void this.iconChanged().then(()=>{this.setButtonStyle(this.getButtonStyle());this.stateChanged();});
	}
	// Plugin::reload_menu: the view hides the window first, saving nothing
	// that this reload replaced
	reloadMenu():void{
		if(!this.constructed)return;
		this.send({kind:'reload',favorites:[...this.settings.favorites.values()],recent:[...this.settings.recent.values()]});
		this.invalidate();
	}
	private invalidate():void{
		this.applications.invalidate();
		this.send({kind:'invalidate'});
	}
	// Plugin::set_button_style: the view shows and hides the parts
	setButtonStyle(style:number):void{
		this.settings.buttonIconVisible.assign((style&1)!==0);
		this.settings.buttonTitleVisible.assign((style&2)!==0);
	}
	setButtonTitle(title:string):void{this.settings.buttonTitle.assign(title);}
	async setButtonIconName(icon:string):Promise<void>{
		this.settings.buttonIconName.assign(icon);
		await this.iconChanged();
	}
	// Plugin::icon_changed, with the pixel size size_changed gives it
	private async iconChanged():Promise<void>{
		const icon=this.settings.buttonIconName.value;
		const pixel=this.metrics.iconSize*(this.settings.buttonSingleRow.value?1:this.metrics.nrows);
		this.fileIcon=icon.startsWith('/');
		this.buttonIcon=(await this.services.icons.lookup(icon,pixel,this.scale))?.url??'';
	}

	// Profile::init_fallback: g_get_real_name, ~/.face and its monitor
	private async initFallback():Promise<void>{
		const {fs,env}=this.services;
		const user=env.USER||env.LOGNAME||'';
		let name='Unknown';
		try{
			const passwd=new TextDecoder().decode(await fs.readFile('/etc/passwd'));
			for(const line of passwd.split('\n')){
				const fields=line.split(':');
				if(fields[0]!==user||fields.length<7)continue;
				// g_get_real_name: the GECOS name before the first comma, & is the capitalized user
				const gecos=fields[4].split(',')[0].replace(/&/g,user.charAt(0).toUpperCase()+user.slice(1));
				if(gecos)name=gecos;
				break;
			}
		}catch{/* no passwd entry */}
		if(name==='Unknown')name=user;
		this.profile.username='<b><big>'+name.replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\'':'&#39;','"':'&quot;'}[c]!))+'</big></b>';
		this.profilePath=(env.HOME||'/').replace(/\/+$/,'')+'/.face';
		this.subscriptions.push(fs.watch(this.profilePath,()=>void this.updatePicture().then(()=>this.stateChanged())));
		await this.updatePicture();
	}
	// Profile::update_picture: the image at 32x32; the round clip is the view's
	private async updatePicture():Promise<void>{
		let picture='';
		try{
			if(!(await this.services.fs.stat(this.profilePath)).directory){
				const url=await this.services.fs.openUrl(this.profilePath);
				if(this.pictureRelease)this.services.fs.releaseUrl(this.pictureRelease);
				this.pictureRelease=url.releaseId;picture=url.url;
			}
		}catch{/* no picture: the avatar-default icon */}
		if(!picture)picture=(await this.services.icons.lookup('avatar-default',32,this.scale))?.url??'';
		this.profile.picture=picture;
	}

	private loadApplications():void{
		if(this.applications.load()&&this.menu)this.send({kind:'menu',menu:this.menu});
	}
	// ApplicationsPage::load_contents: the view receives the menu
	private loadContents(loaded:boolean):void{
		const generation=++this.serial;
		this.menuTask=this.menuTask.then(async()=>{
			const menu=loaded?await this.buildMenu():{valid:false,launchers:[],categories:[],favorites:[],recent:[]};
			if(this.disposed||generation!==this.serial)return;
			this.search.setMenuItems(loaded?this.applications.findAll():[]);
			this.menu=menu;
			this.send({kind:'menu',menu});
		}).catch(error=>console.error('Whisker Menu: building the menu failed:',error));
	}
	private async iconUrl(icon:ElementIcon|undefined,size:number,fallback:string):Promise<string>{
		if(size<=1)return '';
		const name=icon?.kind==='file'?icon.path:icon?.name;
		const found=name?await this.services.icons.lookup(name,size,this.scale):undefined;
		return found?.url??(await this.services.icons.lookup(fallback,size,this.scale))?.url??'';
	}
	private async buildMenu():Promise<WhiskerMenuData>{
		const launcherSize=this.settings.launcherIconSize.getSize(),categorySize=this.settings.categoryIconSize.getSize();
		this.iconSizes={launcher:launcherSize,category:categorySize};
		const autostart=await this.autostartIds();
		const launchers=await Promise.all(this.applications.findAll().map(async launcher=>({
			id:launcher.getDesktopId(),icon:await this.iconUrl(launcher.getIcon(),launcherSize,'application-x-executable'),
			text:launcher.getText()??'',tooltip:launcher.getTooltip(),displayName:launcher.getDisplayName(),uri:launcher.getUri(),
			actions:await Promise.all(launcher.getActions().map(async action=>({name:action.getName(),icon:(await this.services.icons.lookup(action.getIcon()??'',16,this.scale))?.url??''}))),
			autostart:autostart.has(launcher.getDesktopId())&&await launcher.hasAutoStart(this.ctx),
		})));
		const rows=async(input:readonly CategoryRow[]):Promise<WhiskerRow[]>=>Promise.all(input.map(async row=>row.kind!=='category'?row:
			{kind:'category' as const,icon:await this.iconUrl(row.icon,launcherSize,'applications-other'),text:row.text,tooltip:row.tooltip,children:await rows(row.children)}));
		const categories=await Promise.all(this.applications.getCategories().map(async category=>{
			const model=category.getModel();
			return {icon:await this.iconUrl(category.getIcon(),categorySize,'applications-other'),text:category.getText()??'',tooltip:category.getTooltip(),
				hasSeparators:category.hasSeparators(),tree:model.tree,rows:await rows(model.rows)};
		}));
		return {valid:this.applications.getStatus()===LoadStatus.Done,launchers,categories,
			favorites:[...this.settings.favorites.values()],recent:[...this.settings.recent.values()]};
	}
	// the autostart directories hold few files: list them once, not one lookup per launcher
	private async autostartIds():Promise<Set<string>>{
		const ids=new Set<string>();
		for(const dir of resourceDirs(this.services.env,'config')){
			try{for(const name of await this.services.fs.readDir(dir.replace(/\/+$/,'')+'/autostart'))ids.add(name);}catch{/* no directory */}
		}
		return ids;
	}
	// Window::show reloads icon sizes; the view needs icons of the new size
	private async checkIconSizes():Promise<void>{
		if(!this.menu)return;
		if(this.iconSizes.launcher===this.settings.launcherIconSize.getSize()&&this.iconSizes.category===this.settings.categoryIconSize.getSize())return;
		const menu=await this.buildMenu();
		menu.valid=this.menu.valid&&this.applications.getStatus()===LoadStatus.Done;
		this.menu=menu;
		this.send({kind:'menu',menu});
	}
	private async checkCommands():Promise<void>{
		const before=this.settings.command.map(command=>command.getStatus());
		for(const command of this.settings.command)await command.check(this.ctx);
		if(this.settings.command.some((command,i)=>command.getStatus()!==before[i]))this.stateChanged();
	}

	private element(key:string):Element|undefined{
		if(key==='run')return this.runAction;
		if(key.startsWith('action:'))return this.settings.searchActions.at(Number(key.slice(7)));
		if(key.startsWith('launcher:'))return this.applications.find(key.slice(9));
		return undefined;
	}
	private launcher(value:unknown):Launcher|undefined{return typeof value==='string'?this.applications.find(value):undefined;}

	// the panel worker's entry for a plugin-event: the JSON value parsed, the
	// intents run in order, and a confirm answer bypasses the queue because
	// the intent waiting for it holds the queue
	private events:Promise<void>=Promise.resolve();
	handle(name:string,json:unknown):Promise<void>{
		let value:unknown;
		try{value=typeof json==='string'&&json?JSON.parse(json):undefined;}catch{value=undefined;}
		if(name==='confirm-response')return this.event(name,value);
		const run=this.events.then(()=>this.event(name,value));
		this.events=run.catch(error=>console.error('Whisker Menu: '+name+' failed:',error));
		return run;
	}
	// a view intent; values are the parsed JSON of the plugin-event
	async event(name:string,value:unknown):Promise<void>{
		const v=(value??{}) as Record<string,unknown>;
		switch(name){
			case 'load':this.loadApplications();break;
			case 'search':await this.searchFilter(v.text as string|null,v.favorites as WhiskerListState,v.recent as WhiskerListState);break;
			case 'run':{
				const element=this.element(String(v.key));
				if(!element)break;
				if(typeof v.action==='number'&&element instanceof Launcher){
					const action=element.getActions()[v.action];
					if(action)await element.runAction(this.ctx,action);
				}else await element.run(this.ctx);
				break;
			}
			case 'save':
				// Window::hide: wm_settings->favorites.save () and recent.save ()
				if(Array.isArray(v.favorites))this.settings.favorites.replace(v.favorites as string[],true);
				if(Array.isArray(v.recent))this.settings.recent.replace(v.recent as string[],true);
				this.settings.favorites.save();
				this.settings.recent.save();
				break;
			case 'lists':
				if(Array.isArray(v.favorites))this.settings.favorites.replace(v.favorites as string[],true);
				if(Array.isArray(v.recent))this.settings.recent.replace(v.recent as string[],true);
				break;
			case 'setting':{
				const write=writable[String(v.key)];
				if(write){write(this.settings,v.value);this.settings.preventInvalid();}
				if(v.reload===true)this.reloadMenu();
				await this.checkIconSizes();
				this.stateChanged();
				break;
			}
			case 'button-style':this.setButtonStyle(Number(value));this.stateChanged();break;
			case 'button-title':this.setButtonTitle(String(value));this.stateChanged();break;
			case 'button-icon':await this.setButtonIconName(String(value));this.stateChanged();break;
			case 'command':{
				const command=this.settings.command[Number(value)];
				if(command)await command.spawn(this.ctx);
				break;
			}
			case 'command-set':{
				const command=this.settings.command[Number(v.index)];
				if(command&&typeof v.command==='string')command.set(v.command);
				break;
			}
			case 'command-shown':{
				const command=this.settings.command[Number(v.index)];
				if(command)command.setShown(v.shown===true);
				this.stateChanged();
				break;
			}
			case 'commands-check':await this.checkCommands();break;
			case 'search-action-add':this.settings.searchActions.pushBack(this.settings.newSearchAction('','','',false));break;
			case 'search-action-remove':{
				const action=this.settings.searchActions.at(Number(value));
				if(action)this.settings.searchActions.erase(action);
				break;
			}
			case 'search-action-set':{
				const action=this.settings.searchActions.at(Number(v.index));
				if(!action)break;
				if(v.field==='name')action.setName(String(v.value));
				else if(v.field==='pattern')action.setPattern(String(v.value));
				else if(v.field==='command')action.setCommand(String(v.value));
				else if(v.field==='regex')action.setIsRegex(v.value===true);
				break;
			}
			// Plugin::configure "destroy": wm_settings->search_actions.save ()
			case 'search-actions-save':this.settings.searchActions.save();this.stateChanged();break;
			case 'help':await this.spawnCommandLine('xfce-open --launch WebBrowser '+PLUGIN_WEBSITE,null);break;
			case 'confirm-response':{
				const resolve=this.confirms.get(Number(v.serial));
				this.confirms.delete(Number(v.serial));
				resolve?.(v.accept===true);
				break;
			}
			case 'add-desktop':await this.addToDesktop(this.launcher(value));break;
			case 'add-panel':this.addToPanel(this.launcher(value));break;
			case 'autostart':{
				const launcher=this.launcher(v.id);
				if(!launcher)break;
				await launcher.setAutoStart(this.ctx,v.enabled===true);
				const autostart=await launcher.hasAutoStart(this.ctx);
				const data=this.menu?.launchers.find(item=>item.id===launcher.getDesktopId());
				if(data)data.autostart=autostart;
				this.send({kind:'autostart',id:launcher.getDesktopId(),value:autostart});
				break;
			}
			case 'edit':{
				const launcher=this.launcher(value);
				if(launcher)await this.spawnCommandLine('xfce-desktop-item-edit \''+launcher.getUri()+'\'','Unable to edit launcher.');
				break;
			}
			case 'hide-launcher':{
				const launcher=this.launcher(value);
				// the platform garcon may not watch the user data directory
				if(launcher&&await launcher.hide(this.ctx))this.invalidate();
				break;
			}
			case 'menu-editor':await this.settings.command[Commands.CommandMenuEditor].spawn(this.ctx);break;
		}
	}

	private async searchFilter(text:string|null,favorites:WhiskerListState|undefined,recent:WhiskerListState|undefined):Promise<void>{
		const apply=(list:typeof this.settings.favorites,state:WhiskerListState|undefined)=>{
			if(!state)return;
			if(state.data.join('\n')!==list.values().join('\n'))list.replace(state.data,true);
			list.setOrderUnchanged(state.orderUnchanged);
		};
		apply(this.settings.favorites,favorites);
		apply(this.settings.recent,recent);
		if(text!==null){
			await this.runAction.prepare(this.services.fs,this.services.env,new Query(text));
		}
		const result=this.search.setFilter(text);
		const rows:WhiskerSearchRow[]=[];
		const size=this.settings.launcherIconSize.getSize();
		for(const element of result?.elements??[]){
			const key=element===this.runAction?'run':element instanceof Launcher?'launcher:'+element.getDesktopId():'action:'+this.settings.searchActions.values().indexOf(element as SearchAction);
			rows.push({key,icon:await this.iconUrl(element.getIcon(),size,'application-x-executable'),text:element.getText()??'',tooltip:element.getTooltip(),
				launcher:element instanceof Launcher?element.getDesktopId():null});
		}
		// a repeated filter changes nothing; the view keeps its results
		if(text!==null&&!result)return;
		this.send({kind:'search',text,rows,message:result?.message??false,
			favorites:this.settings.favorites.isOrderUnchanged(),recent:this.settings.recent.isOrderUnchanged()});
	}

	// Page::add_selected_to_desktop
	private async addToDesktop(launcher:Launcher|undefined):Promise<void>{
		if(!launcher)return;
		const {fs,env}=this.services;
		const source=launcher.getFile();
		const destination=(await userDesktopDir(fs,env))+'/'+source.slice(source.lastIndexOf('/')+1);
		try{
			// g_file_copy (G_FILE_COPY_NONE) then g_chmod 0755; the trusted
			// checksum of xfce_g_file_set_trusted needs GIO metadata
			await fs.copy(source,destination,{overwrite:false,mode:0o755});
		}catch(error){this.ctx.error('Unable to add launcher to desktop.',String((error as Error)?.message??error));}
	}
	// Page::add_selected_to_panel: AddNewItem on org.xfce.Panel. Not awaited:
	// the panel serves that call after this event returns
	private addToPanel(launcher:Launcher|undefined):void{
		if(!launcher)return;
		this.services.bus.call('org.xfce.Panel','/org/xfce/Panel','org.xfce.Panel','AddNewItem','sas',['launcher',[launcher.getDesktopId()]])
			.catch(error=>this.ctx.error('Unable to add launcher to panel.',String((error as Error)?.message??error)));
	}
	// g_spawn_command_line_async with an error dialog, or g_warning for help
	private async spawnCommandLine(command:string,errorText:string|null):Promise<void>{
		try{await this.services.launcher.spawn(shellParseArgv(command));}
		catch(error){
			if(errorText)this.ctx.error(errorText,String((error as Error)?.message??error));
			else console.warn('Unable to open the following url: '+PLUGIN_WEBSITE);
		}
	}

	// Plugin::remote_event: the view applies the hide time and toggles
	remoteEvent(name:string,value:unknown):boolean{
		if(name!=='popup')return false;
		// G_VALUE_HOLDS_INT: an int32 variant, not the int64 of --plugin-event
		const position=typeof value==='number'&&Number.isInteger(value)?value:WindowPosition.PositionAtButton;
		this.send({kind:'popup',position});
		return true;
	}

	// resolves once every settings write so far has been sent
	flush():Promise<void>{return this.settings.flush();}
	whenMenuBuilt():Promise<void>{return this.applications.whenLoaded().then(()=>this.menuTask);}

	dispose():void{
		this.disposed=true;
		for(const unsubscribe of this.subscriptions.splice(0))unsubscribe();
		if(this.pictureRelease)this.services.fs.releaseUrl(this.pictureRelease);
		this.pictureRelease=null;
		for(const resolve of this.confirms.values())resolve(false);
		this.confirms.clear();
	}
}
