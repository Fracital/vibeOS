// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/launcher.h and launcher.cpp.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// A GarconMenuItem is the platform garcon DesktopEntry.
import type {DesktopEntry} from '../../../../vgtk/platform/types.ts';
import {expandFieldCodes,markupEscape,uriFromPath} from '../launcher/launcher-exec.ts';
import {Element,type ElementContext} from './element.ts';
import {launcherSearchFields,searchLauncherFields,type LauncherSearchFields,type Query} from './query.ts';
import {ViewAsIcons,type DisplaySettings} from './search-action.ts';
import {findProgramInPath,rcConfigOpen,resourceLookup,resourceLookupAll,resourceSaveLocation} from './whisker-util.ts';

// the display settings plus launcher_show_name
export interface LauncherSettings extends DisplaySettings {readonly launcherShowName:boolean}

// DesktopAction wraps a GarconMenuItemAction
export class DesktopAction {
	constructor(private readonly action:{name:string;exec:string;icon?:string}){}
	getName():string{return this.action.name;}
	getIcon():string|null{return this.action.icon??null;}
	getCommand():string{return this.action.exec;}
}

export class Launcher extends Element {
	private readonly displayName:string;
	private readonly fields:LauncherSearchFields;
	private readonly actions:DesktopAction[]=[];
	constructor(private readonly item:DesktopEntry,settings:LauncherSettings,rtl=false){
		super();
		// fetch icon
		this.setIcon(item.icon??'application-x-executable');
		// fetch text
		let name=item.name??'';
		let genericName=item.genericName??'';
		if(!settings.launcherShowName&&genericName)[name,genericName]=[genericName,name];
		this.displayName=name;
		const details=item.comment??genericName;
		// create display text
		const direction=rtl?'‏':'‎';
		if(settings.launcherShowDescription&&settings.viewMode!==ViewAsIcons)
			this.setText(direction+'<b>'+markupEscape(this.displayName)+'</b>\n'+direction+markupEscape(details));
		else this.setText(direction+markupEscape(this.displayName));
		this.setTooltip(details);
		// create search text for display name, keywords and command
		this.fields=launcherSearchFields(item,settings.launcherShowName);
		// fetch desktop actions
		for(const action of item.actions??[])this.actions.push(new DesktopAction(action));
	}
	getActions():DesktopAction[]{return this.actions;}
	getDisplayName():string{return this.displayName;}
	getDesktopId():string{return this.item.id;}
	getFile():string{return this.item.path;}
	getUri():string{return uriFromPath(this.item.path);}
	getEntry():DesktopEntry{return this.item;}

	async hasAutoStart(ctx:ElementContext):Promise<boolean>{
		const filename='autostart/'+this.getDesktopId();
		// check if autostart launcher exists
		const path=await resourceLookup(ctx.services.fs,ctx.services.env,'config',filename);
		if(!path)return false;
		// check if launcher is hidden or invalid
		const config=await rcConfigOpen(ctx.services.fs,ctx.services.env,'config',filename,true);
		if(!config)return false;
		config.rc.setGroup('Desktop Entry');
		const hidden=config.rc.readBoolEntry('Hidden',false);
		const invalid=!config.rc.readEntry('Exec',null);
		return !hidden&&!invalid;
	}

	// adapted from xfce4-appfinder appfinder-window.c
	async hide(ctx:ElementContext):Promise<boolean>{
		const {fs,env}=ctx.services;
		// look up the correct relative path
		let relpath:string|null=null;
		const uri=this.getUri();
		for(const dir of await resourceLookupAll(fs,env,'data','applications/')){
			if(uri.slice(7).startsWith(dir)){relpath=uri.slice(7+dir.length-13);break;}
		}
		if(!relpath)return false;
		relpath=decodeURIComponent(relpath);
		const path=await resourceSaveLocation(fs,env,'data',relpath,false);
		const message='To unhide it you have to manually remove the file "'+path+'" or open the file and remove the line "Hidden=true".';
		if(!await ctx.confirm({icon:null,confirmLabel:'Hide Application',secondary:message,primary:'Are you sure you want to hide "'+this.displayName+'"?'}))return false;
		if(this.getFile()!==path){
			try{await fs.copy(this.getFile(),path,{overwrite:false});}catch{/* g_file_copy error is ignored */}
		}
		const config=await rcConfigOpen(fs,env,'data',relpath,false);
		if(config){
			config.rc.setGroup('Desktop Entry');
			config.rc.writeBoolEntry('Hidden',true);
			await config.close();
		}
		return true;
	}

	override async run(ctx:ElementContext):Promise<void>{
		// expand the field codes
		const string=this.item.exec;
		if(!string)return;
		const command=expandFieldCodes(string,{uriList:[],icon:this.item.icon,name:this.item.name,uri:this.getUri(),
			requiresTerminal:this.item.terminal===true,terminalOpener:await terminalOpener(ctx)});
		// parse and spawn command
		await this.spawn(ctx,command,this.item.pathDirectory??null,this.item.startupNotify===true,this.item.icon??null);
	}

	async runAction(ctx:ElementContext,action:DesktopAction):Promise<void>{
		const string=action.getCommand();
		if(!string)return;
		const command=expandFieldCodes(string,{uriList:[],icon:action.getIcon()??undefined,name:action.getName(),uri:this.getUri(),
			requiresTerminal:false,terminalOpener:await terminalOpener(ctx)});
		await this.spawn(ctx,command,this.item.pathDirectory??null,this.item.startupNotify===true,action.getIcon());
	}

	override search(query:Query):number{return searchLauncherFields(this.fields,query);}

	async setAutoStart(ctx:ElementContext,enabled:boolean):Promise<void>{
		const {fs,env}=ctx.services;
		// fetch autostart path for launcher
		const filename='autostart/'+this.getDesktopId();
		const path=await resourceSaveLocation(fs,env,'config',filename,true);
		// always remove launcher from autostart directory
		try{await fs.unlink(path);}catch{/* g_remove result is ignored */}
		if(enabled){
			// copy launcher to autostart directory
			try{await fs.copy(this.getFile(),path,{overwrite:false});}catch{/* g_file_copy error is ignored */}
		}else if(await this.hasAutoStart(ctx)){
			// disable global autostart
			const config=await rcConfigOpen(fs,env,'config',filename,false);
			if(config){
				config.rc.setGroup('Desktop Entry');
				config.rc.writeBoolEntry('Hidden',true);
				await config.close();
			}
		}
	}
}

// xfce_expand_desktop_entry_field_codes prefixes a terminal command with
// xfce-open when g_find_program_in_path finds it, otherwise exo-open
async function terminalOpener(ctx:ElementContext):Promise<string>{
	return await findProgramInPath(ctx.services.fs,ctx.services.env,'xfce-open')?'xfce-open':'exo-open';
}
