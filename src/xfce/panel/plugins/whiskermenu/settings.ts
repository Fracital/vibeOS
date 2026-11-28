// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/settings.h and settings.cpp.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// Settings live in the panel's xfconf channel below the plugin property
// base (/plugins/plugin-N). The panel worker hands the plugin a fresh
// snapshot of that base whenever the channel changes; update () delivers
// each changed property to property_changed, as the "property-changed"
// handler does. As in xfconf-cache.c, a value equal to the cached one is
// not delivered, except the string array echo of a save (StringList's
// m_saved handling depends on it).
import {Command} from './command.ts';
import {IconSizeValue} from './icon-size.ts';
import {SearchAction,type DisplaySettings} from './search-action.ts';
import {BooleanSetting,IconSizeSetting,IntegerSetting,StringList,StringSetting,type SettingValue,type SettingsOwner} from './settings-values.ts';
import type {XfceRc} from './whisker-util.ts';

export enum ViewMode { ViewAsIcons=0, ViewAsList, ViewAsTree }
export enum DefaultCategory { CategoryFavorites=0, CategoryRecent, CategoryAll }
export enum ProfileShape { ProfileRound=0, ProfileSquare, ProfileHidden }
export enum Commands {
	CommandSettings=0, CommandLockScreen, CommandSwitchUser, CommandLogOutUser, CommandRestart,
	CommandShutDown, CommandSuspend, CommandHibernate, CommandLogOut, CommandMenuEditor, CommandProfile, CountCommands,
}
// SHRT_MAX
const SHRT_MAX=32767;

// what property_changed asks of the plugin
export interface SettingsPlugin {reloadMenu():void;reloadButton():void}
// the channel writes; paths are relative to the property base
export interface SettingsChannel {
	set(property:string,value:boolean|number|string|string[],signature:'b'|'i'|'s'|'as'):Promise<void>;
	reset(property:string,recursive:boolean):Promise<void>;
}

export class SearchActionList {
	private defaultValue:SearchAction[]=[];
	private data:SearchAction[];
	private modified=false;
	constructor(private readonly settings:Settings,data:SearchAction[]){
		this.data=data;
		this.clone(this.data,this.defaultValue);
	}
	empty():boolean{return !this.data.length;}
	values():readonly SearchAction[]{return this.data;}
	at(pos:number):SearchAction{return this.data[pos];}
	size():number{return this.data.length;}
	erase(value:SearchAction):void{
		const index=this.data.indexOf(value);
		if(index>=0)this.data.splice(index,1);
		this.modified=true;
	}
	pushBack(value:SearchAction):void{this.data.push(value);this.modified=true;}
	setModified():void{this.modified=true;}
	isModified():boolean{return this.modified;}
	loadRc(rc:XfceRc,isDefault:boolean):void{
		const size=rc.readIntEntry('search-actions',-1);
		if(size<0)return;
		for(let i=0;i<size;++i){
			const key='action'+i;
			if(!rc.hasGroup(key))continue;
			rc.setGroup(key);
			const action=this.settings.newSearchAction(rc.readEntry('name',''),rc.readEntry('pattern',''),rc.readEntry('command',''),rc.readBoolEntry('regex',false));
			if(!this.data.some(current=>current.equals(action))){
				this.data.push(action);
				this.modified=true;
			}
		}
		if(isDefault){
			this.clone(this.data,this.defaultValue);
			this.modified=false;
		}
	}
	// SearchActionList::load (): read every action from the channel
	loadChannel():void{
		const read=this.settings.channelValue.bind(this.settings);
		const size=read('/search-actions');
		if(typeof size!=='number'||!Number.isInteger(size)||size<0)return;
		this.data=[];
		const string=(value:SettingValue)=>typeof value==='string'?value:null;
		for(let i=0;i<size;++i){
			const base='/search-actions/action-'+i+'/';
			this.data.push(this.settings.newSearchAction(string(read(base+'name')),string(read(base+'pattern')),string(read(base+'command')),read(base+'regex')===true));
		}
		this.modified=false;
	}
	load(property:string,value:SettingValue):boolean{
		if(property==='/search-actions'){
			if(value!==undefined)this.loadChannel();
			else this.clone(this.defaultValue,this.data);
			return true;
		}
		// sscanf ("/search-actions/action-%d/%14s")
		const match=/^\/search-actions\/action-([+-]?\d+)\/(\S{1,14})/.exec(property);
		if(!match)return false;
		const index=Number(match[1]),field=match[2];
		if(index>=this.size())return true;
		const action=this.data[index];
		if(!action)return true;
		if(field==='name'&&typeof value==='string')action.setName(value);
		else if(field==='pattern'&&typeof value==='string')action.setPattern(value);
		else if(field==='command'&&typeof value==='string')action.setCommand(value);
		else if(field==='regex'&&typeof value==='boolean')action.setIsRegex(value);
		return true;
	}
	save():void{
		if(!this.modified||!this.settings.hasChannel)return;
		this.settings.resetChannel('/search-actions',true);
		const size=this.data.length;
		this.settings.store('/search-actions',size,'i');
		for(let i=0;i<size;++i){
			const action=this.data[i],base='/search-actions/action-'+i+'/';
			this.settings.store(base+'name',action.getName(),'s');
			this.settings.store(base+'pattern',action.getPattern(),'s');
			this.settings.store(base+'command',action.getCommand(),'s');
			this.settings.store(base+'regex',action.getIsRegex(),'b');
		}
		this.modified=false;
	}
	private clone(input:readonly SearchAction[],out:SearchAction[]):void{
		const copies=input.map(action=>this.settings.newSearchAction(action.getName(),action.getPattern(),action.getCommand(),action.getIsRegex()));
		out.splice(0,out.length,...copies);
	}
}

const equal=(a:SettingValue,b:SettingValue):boolean=>{
	if(Array.isArray(a)||Array.isArray(b))return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>equal(v,b[i]));
	return a===b;
};

export class Settings implements SettingsOwner, DisplaySettings {
	private buttonTitleDefaultValue='Applications';
	private readonly cache=new Map<string,SettingValue>();
	private readonly echo=new Set<string>();
	private blocked=0;
	channel:SettingsChannel|null=null;

	readonly favorites:StringList;
	readonly recent:StringList;
	readonly customMenuFile:StringSetting;
	readonly buttonTitle:StringSetting;
	readonly buttonIconName:StringSetting;
	readonly buttonTitleVisible:BooleanSetting;
	readonly buttonIconVisible:BooleanSetting;
	readonly buttonSingleRow:BooleanSetting;
	readonly launcherShowNameSetting:BooleanSetting;
	readonly launcherShowDescriptionSetting:BooleanSetting;
	readonly launcherShowTooltip:BooleanSetting;
	readonly launcherIconSize:IconSizeSetting;
	readonly categoryHoverActivate:BooleanSetting;
	readonly categoryShowName:BooleanSetting;
	readonly sortCategories:BooleanSetting;
	readonly categoryIconSize:IconSizeSetting;
	readonly viewModeSetting:IntegerSetting;
	readonly defaultCategory:IntegerSetting;
	readonly recentItemsMax:IntegerSetting;
	readonly favoritesInRecent:BooleanSetting;
	readonly positionProfileAlternate:BooleanSetting;
	readonly positionSearchAlternate:BooleanSetting;
	readonly positionCommandsAlternate:BooleanSetting;
	readonly positionCategoriesAlternate:BooleanSetting;
	readonly positionCategoriesHorizontal:BooleanSetting;
	readonly stayOnFocusOut:BooleanSetting;
	readonly profileShape:IntegerSetting;
	readonly command:Command[];
	readonly confirmSessionCommand:BooleanSetting;
	readonly searchActions:SearchActionList;
	readonly menuWidth:IntegerSetting;
	readonly menuHeight:IntegerSetting;
	readonly menuOpacity:IntegerSetting;

	constructor(private readonly plugin:SettingsPlugin,private readonly rtl=false){
		this.favorites=new StringList(this,'/favorites',['xfce4-web-browser.desktop','xfce4-mail-reader.desktop','xfce4-file-manager.desktop','xfce4-terminal-emulator.desktop']);
		this.recent=new StringList(this,'/recent',[]);
		this.customMenuFile=new StringSetting(this,'/custom-menu-file');
		this.buttonTitle=new StringSetting(this,'/button-title',this.buttonTitleDefaultValue);
		this.buttonIconName=new StringSetting(this,'/button-icon','org.xfce.panel.whiskermenu');
		this.buttonTitleVisible=new BooleanSetting(this,'/show-button-title',false);
		this.buttonIconVisible=new BooleanSetting(this,'/show-button-icon',true);
		this.buttonSingleRow=new BooleanSetting(this,'/button-single-row',false);
		this.launcherShowNameSetting=new BooleanSetting(this,'/launcher-show-name',true);
		this.launcherShowDescriptionSetting=new BooleanSetting(this,'/launcher-show-description',true);
		this.launcherShowTooltip=new BooleanSetting(this,'/launcher-show-tooltip',true);
		this.launcherIconSize=new IconSizeSetting(this,'/launcher-icon-size',IconSizeValue.Small);
		this.categoryHoverActivate=new BooleanSetting(this,'/hover-switch-category',false);
		this.categoryShowName=new BooleanSetting(this,'/category-show-name',true);
		this.sortCategories=new BooleanSetting(this,'/sort-categories',true);
		this.categoryIconSize=new IconSizeSetting(this,'/category-icon-size',IconSizeValue.Smaller);
		this.viewModeSetting=new IntegerSetting(this,'/view-mode',ViewMode.ViewAsList,ViewMode.ViewAsIcons,ViewMode.ViewAsTree);
		this.defaultCategory=new IntegerSetting(this,'/default-category',DefaultCategory.CategoryFavorites,DefaultCategory.CategoryFavorites,DefaultCategory.CategoryAll);
		this.recentItemsMax=new IntegerSetting(this,'/recent-items-max',10,0,100);
		this.favoritesInRecent=new BooleanSetting(this,'/favorites-in-recent',false);
		this.positionProfileAlternate=new BooleanSetting(this,'/position-profile-alternate',false);
		this.positionSearchAlternate=new BooleanSetting(this,'/position-search-alternate',false);
		this.positionCommandsAlternate=new BooleanSetting(this,'/position-commands-alternate',false);
		this.positionCategoriesAlternate=new BooleanSetting(this,'/position-categories-alternate',false);
		this.positionCategoriesHorizontal=new BooleanSetting(this,'/position-categories-horizontal',false);
		this.stayOnFocusOut=new BooleanSetting(this,'/stay-on-focus-out',false);
		this.profileShape=new IntegerSetting(this,'/profile-shape',ProfileShape.ProfileRound,ProfileShape.ProfileRound,ProfileShape.ProfileHidden);
		this.confirmSessionCommand=new BooleanSetting(this,'/confirm-session-command',true);
		// libxfce4ui 4.21.9 in the wasm build: LIBXFCE4UI_CHECK_VERSION (4, 21, 0)
		this.searchActions=new SearchActionList(this,[
			this.newSearchAction('Man Pages','#','xfce-open --launch TerminalEmulator man %s',false),
			this.newSearchAction('Search the Web','?','xfce-open --launch WebBrowser https://duckduckgo.com/?q=%u',false),
			this.newSearchAction('Search for Files','-','catfish --path=~ --start %s',false),
			this.newSearchAction('Wikipedia','!w','xfce-open --launch WebBrowser https://en.wikipedia.org/wiki/%u',false),
			this.newSearchAction('Run in Terminal','!','xfce-open --launch TerminalEmulator %s',false),
			this.newSearchAction('Open URI','^(file|http|https):\\/\\/(.*)$','xfce-open \\0',true),
		]);
		this.menuWidth=new IntegerSetting(this,'/menu-width',450,10,SHRT_MAX);
		this.menuHeight=new IntegerSetting(this,'/menu-height',500,10,SHRT_MAX);
		this.menuOpacity=new IntegerSetting(this,'/menu-opacity',100,0,100);
		this.command=[
			new Command(this,'/command-settings','/show-command-settings','org.xfce.settings.manager','preferences-desktop','_Settings Manager','xfce4-settings-manager',true,'Failed to open settings manager.'),
			new Command(this,'/command-lockscreen','/show-command-lockscreen','xfsm-lock','system-lock-screen','_Lock Screen','xflock4',true,'Failed to lock screen.'),
			new Command(this,'/command-switchuser','/show-command-switchuser','xfsm-switch-user','system-users','Switch _User','xfce4-session-logout --switch-user',false,'Failed to switch user.'),
			new Command(this,'/command-logoutuser','/show-command-logoutuser','xfsm-logout','system-log-out','Log _Out','xfce4-session-logout --logout --fast',false,'Failed to log out.','Are you sure you want to log out?','Logging out in %d seconds.'),
			new Command(this,'/command-restart','/show-command-restart','xfsm-reboot','system-reboot','_Restart','xfce4-session-logout --reboot --fast',false,'Failed to restart.','Are you sure you want to restart?','Restarting computer in %d seconds.'),
			new Command(this,'/command-shutdown','/show-command-shutdown','xfsm-shutdown','system-shutdown','Shut _Down','xfce4-session-logout --halt --fast',false,'Failed to shut down.','Are you sure you want to shut down?','Turning off computer in %d seconds.'),
			new Command(this,'/command-suspend','/show-command-suspend','xfsm-suspend','system-suspend','Suspe_nd','xfce4-session-logout --suspend',false,'Failed to suspend.','Do you want to suspend to RAM?','Suspending computer in %d seconds.'),
			new Command(this,'/command-hibernate','/show-command-hibernate','xfsm-hibernate','system-hibernate','_Hibernate','xfce4-session-logout --hibernate',false,'Failed to hibernate.','Do you want to suspend to disk?','Hibernating computer in %d seconds.'),
			new Command(this,'/command-logout','/show-command-logout','xfsm-logout','system-log-out','Log Ou_t...','xfce4-session-logout',true,'Failed to log out.'),
			new Command(this,'/command-menueditor','/show-command-menueditor','menu-editor','xfce4-menueditor','_Edit Applications','menulibre',true,'Failed to launch menu editor.'),
			new Command(this,'/command-profile','/show-command-profile','avatar-default','preferences-desktop-user','Edit _Profile','mugshot',true,'Failed to edit profile.'),
		];
	}
	get hasChannel():boolean{return this.channel!==null;}
	get launcherShowName():boolean{return this.launcherShowNameSetting.value;}
	get launcherShowDescription():boolean{return this.launcherShowDescriptionSetting.value;}
	get viewMode():number{return this.viewModeSetting.value;}
	get buttonTitleDefault():string{return this.buttonTitleDefaultValue;}
	newSearchAction(name:string|null,pattern:string|null,command:string|null,isRegex:boolean):SearchAction{
		return new SearchAction(this,()=>this.searchActions?.setModified(),name,pattern,command,isRegex,this.rtl);
	}
	// begin_property_update / end_property_update block the change handler
	beginPropertyUpdate():void{this.blocked++;}
	endPropertyUpdate():void{this.blocked--;}
	store(property:string,value:boolean|number|string|string[],signature:'b'|'i'|'s'|'as'):void{
		if(!this.channel)return;
		this.beginPropertyUpdate();
		this.cache.set(property,value);
		if(Array.isArray(value))this.echo.add(property);
		this.track(property,this.channel.set(property,value,signature));
		this.endPropertyUpdate();
	}
	resetChannel(property:string,recursive:boolean):void{
		if(!this.channel)return;
		for(const key of [...this.cache.keys()])if(key===property||recursive&&key.startsWith(property+'/'))this.cache.delete(key);
		this.track(property,this.channel.reset(property,recursive));
	}
	// a snapshot read while an own write is in flight still has the old
	// value; xfconf's cache would hold the new one, so the old is not delivered
	private readonly pending=new Map<string,number>();
	private writes:Promise<void>=Promise.resolve();
	private track(property:string,write:Promise<void>):void{
		this.pending.set(property,(this.pending.get(property)??0)+1);
		const done=()=>{const count=(this.pending.get(property)??1)-1;if(count>0)this.pending.set(property,count);else this.pending.delete(property);};
		const tracked=write.then(done,error=>{done();console.error('Whisker Menu: xfconf write of '+property+' failed:',error);});
		this.writes=this.writes.then(()=>tracked);
	}
	// resolves once every write so far has reached the channel
	flush():Promise<void>{return this.writes;}
	// xfconf_channel_get_* on the cached channel snapshot
	channelValue(property:string):SettingValue{return this.cache.get(property);}

	// Settings::load (file, is_default) with the file's contents
	loadRc(rc:XfceRc|null,isDefault:boolean):void{
		if(!rc)return;
		rc.setGroup(null);
		this.favorites.loadRc(rc,isDefault);
		this.recent.loadRc(rc,isDefault);
		this.customMenuFile.loadRc(rc,isDefault);
		this.buttonTitle.loadRc(rc,isDefault);
		this.buttonIconName.loadRc(rc,isDefault);
		this.buttonSingleRow.loadRc(rc,isDefault);
		this.buttonTitleVisible.loadRc(rc,isDefault);
		this.buttonIconVisible.loadRc(rc,isDefault);
		this.launcherShowNameSetting.loadRc(rc,isDefault);
		this.launcherShowDescriptionSetting.loadRc(rc,isDefault);
		this.launcherShowTooltip.loadRc(rc,isDefault);
		if(rc.hasEntry('item-icon-size'))this.launcherIconSize.assign(rc.readIntEntry('item-icon-size',this.launcherIconSize.value));
		this.launcherIconSize.loadRc(rc,isDefault);
		this.categoryHoverActivate.loadRc(rc,isDefault);
		this.categoryShowName.loadRc(rc,isDefault);
		this.categoryIconSize.loadRc(rc,isDefault);
		if(!rc.hasEntry('view-mode')){
			if(rc.readBoolEntry('load-hierarchy',this.viewMode===ViewMode.ViewAsTree)){
				this.viewModeSetting.assign(ViewMode.ViewAsTree);
				if(!rc.hasEntry('sort-categories'))this.sortCategories.assign(false);
			}else if(rc.readBoolEntry('view-as-icons',this.viewMode===ViewMode.ViewAsIcons))this.viewModeSetting.assign(ViewMode.ViewAsIcons);
		}
		this.viewModeSetting.loadRc(rc,isDefault);
		this.sortCategories.loadRc(rc,isDefault);
		if(rc.hasEntry('display-recent-default'))this.defaultCategory.assign(rc.readBoolEntry('display-recent-default',this.defaultCategory.value!==0)?1:0);
		this.defaultCategory.loadRc(rc,isDefault);
		this.recentItemsMax.loadRc(rc,isDefault);
		this.favoritesInRecent.loadRc(rc,isDefault);
		this.positionProfileAlternate.loadRc(rc,isDefault);
		this.positionSearchAlternate.loadRc(rc,isDefault);
		this.positionCommandsAlternate.loadRc(rc,isDefault);
		this.positionCategoriesAlternate.loadRc(rc,isDefault);
		this.positionCategoriesHorizontal.loadRc(rc,isDefault);
		this.stayOnFocusOut.loadRc(rc,isDefault);
		this.profileShape.loadRc(rc,isDefault);
		this.confirmSessionCommand.loadRc(rc,isDefault);
		this.menuWidth.loadRc(rc,isDefault);
		this.menuHeight.loadRc(rc,isDefault);
		this.menuOpacity.loadRc(rc,isDefault);
		for(const command of this.command)command.loadRc(rc,isDefault);
		this.searchActions.loadRc(rc,isDefault);
		this.preventInvalid();
		if(!isDefault){
			this.favorites.save();
			this.recent.save();
			this.searchActions.save();
		}else if(!this.buttonTitle.empty())this.buttonTitleDefaultValue=this.buttonTitle.value;
	}

	// Settings::load (base): connect the channel, then deliver every property
	loadBase(channel:SettingsChannel,properties:Record<string,SettingValue>):void{
		this.channel=channel;
		this.cache.clear();
		const keys=Object.keys(properties).map(key=>'/'+key).sort();
		for(const key of keys)this.cache.set(key,properties[key.slice(1)]);
		for(const key of keys)this.propertyChanged(key,this.cache.get(key));
		this.preventInvalid();
	}

	// the "property-changed" handler for a new channel snapshot
	update(properties:Record<string,SettingValue>):void{
		if(this.blocked)return;
		const next=new Map(Object.entries(properties).map(([key,value])=>['/'+key,value] as [string,SettingValue]));
		for(const key of this.pending.keys()){
			if(this.cache.has(key))next.set(key,this.cache.get(key));else next.delete(key);
		}
		const changed:string[]=[];
		for(const key of new Set([...this.cache.keys(),...next.keys()])){
			const value=next.get(key);
			if(!equal(this.cache.get(key),value)||this.echo.has(key)&&next.has(key))changed.push(key);
		}
		this.echo.clear();
		this.cache.clear();
		for(const [key,value] of next)this.cache.set(key,value);
		for(const key of changed.sort()){
			this.propertyChanged(key,next.get(key));
			this.preventInvalid();
		}
	}

	preventInvalid():void{
		// prevent empty categories
		if(!this.categoryShowName.value&&this.categoryIconSize.value===-1)this.categoryShowName.assign(true);
		// reset default category if recent is hidden
		if(!this.recentItemsMax.value&&this.defaultCategory.value===DefaultCategory.CategoryRecent)this.defaultCategory.assign(DefaultCategory.CategoryFavorites);
		// prevent empty panel button
		if(!this.buttonIconVisible.value){
			if(!this.buttonTitleVisible.value)this.buttonIconVisible.assign(true);
			else if(this.buttonTitle.empty())this.buttonTitle.assign(this.buttonTitleDefaultValue);
		}
	}

	propertyChanged(property:string,value:SettingValue):void{
		let reload=true;
		const list=(setting:StringList)=>{
			const [handled,reloadMenu]=setting.load(property,value);
			if(handled)reload=reloadMenu;
			return handled;
		};
		if(list(this.favorites)||list(this.recent)
				||this.launcherShowNameSetting.load(property,value)
				||this.launcherShowDescriptionSetting.load(property,value)
				||this.sortCategories.load(property,value)
				||this.viewModeSetting.load(property,value)){
			if(reload)this.plugin.reloadMenu();
		}else if(this.buttonTitle.load(property,value)
				||this.buttonIconName.load(property,value)
				||this.buttonTitleVisible.load(property,value)
				||this.buttonIconVisible.load(property,value)
				||this.buttonSingleRow.load(property,value)){
			this.plugin.reloadButton();
		}else if(this.customMenuFile.load(property,value)
				||this.launcherShowTooltip.load(property,value)
				||this.launcherIconSize.load(property,value)
				||this.categoryHoverActivate.load(property,value)
				||this.categoryShowName.load(property,value)
				||this.categoryIconSize.load(property,value)
				||this.defaultCategory.load(property,value)
				||this.recentItemsMax.load(property,value)
				||this.favoritesInRecent.load(property,value)
				||this.positionProfileAlternate.load(property,value)
				||this.positionSearchAlternate.load(property,value)
				||this.positionCommandsAlternate.load(property,value)
				||this.positionCategoriesAlternate.load(property,value)
				||this.positionCategoriesHorizontal.load(property,value)
				||this.stayOnFocusOut.load(property,value)
				||this.profileShape.load(property,value)
				||this.confirmSessionCommand.load(property,value)
				||this.menuWidth.load(property,value)
				||this.menuHeight.load(property,value)
				||this.menuOpacity.load(property,value)
				||this.searchActions.load(property,value)){
			// nothing else to do
		}else{
			for(const command of this.command)if(command.load(property,value))break;
		}
	}
}
