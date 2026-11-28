// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/command.cpp.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// The worker half of Command: the configured command line, its shown
// setting and validity, and g_spawn_command_line_async. get_button,
// get_menuitem and the countdown confirm () dialog are the view half
// (command.view.ts); the view asks the worker to spawn once confirmed.
import type {IconLookup} from '../../../../vgtk/platform/types.ts';
import {shellParseArgv} from '../launcher/launcher-exec.ts';
import type {ElementContext} from './element.ts';
import {BooleanSetting,StringSetting,type SettingValue,type SettingsOwner} from './settings-values.ts';
import {findProgramInPath,type XfceRc} from './whisker-util.ts';

export enum CommandStatus { Unchecked, Invalid, Valid }

export class Command {
	private icon:string;
	private readonly mnemonic:string;
	private readonly text:string;
	private readonly command:StringSetting;
	private readonly shown:BooleanSetting;
	private status=CommandStatus.Unchecked;
	constructor(owner:SettingsOwner,property:string,showProperty:string,
		private readonly iconName:string,private readonly fallbackIcon:string,
		text:string,command:string,shown:boolean,
		private readonly errorText:string,
		private readonly confirmQuestion:string|null=null,private readonly confirmStatus:string|null=null){
		this.mnemonic=text;
		this.command=new StringSetting(owner,property,command);
		this.shown=new BooleanSetting(owner,showProperty,shown);
		// gtk_icon_theme_has_icon is asynchronous here: resolveIcon () decides
		this.icon=iconName;
		// the tooltip is the label without mnemonic underscores
		this.text=text.replace(/_/g,'');
	}
	// the gtk_icon_theme_has_icon half of the constructor
	async resolveIcon(icons:IconLookup):Promise<void>{
		this.icon=await icons.lookup(this.iconName,24)?this.iconName:this.fallbackIcon;
	}
	getIcon():string{return this.icon;}
	get():string{return this.command.value;}
	getShown():boolean{return this.shown.value;}
	getText():string{return this.mnemonic;}
	getTooltip():string{return this.text;}
	getStatus():CommandStatus{return this.status;}
	getErrorText():string{return this.errorText;}
	getConfirmQuestion():string|null{return this.confirmQuestion;}
	getConfirmStatus():string|null{return this.confirmStatus;}
	set(command:string):void{
		if(this.command.equals(command))return;
		this.command.assign(command);
		this.status=CommandStatus.Unchecked;
	}
	setShown(shown:boolean):void{
		if(shown===this.shown.value)return;
		this.shown.assign(shown);
	}
	// the validity half of check (); the view applies shown and sensitive
	async check(ctx:Pick<ElementContext,'services'>):Promise<void>{
		if(this.status!==CommandStatus.Unchecked)return;
		const command=this.command.value;
		let status=CommandStatus.Invalid;
		try{
			const argv=shellParseArgv(command);
			status=await findProgramInPath(ctx.services.fs,ctx.services.env,argv[0])?CommandStatus.Valid:CommandStatus.Invalid;
		}catch{/* g_shell_parse_argv failed */}
		// a set () while the lookup ran makes this result stale
		if(this.status===CommandStatus.Unchecked&&this.command.value===command)this.status=status;
	}
	// whether activate () asks first (wm_settings->confirm_session_command is the caller's)
	needsConfirm(confirmSessionCommand:boolean):boolean{
		return confirmSessionCommand&&this.confirmQuestion!==null&&this.confirmStatus!==null;
	}
	// the spawn half of activate (): g_spawn_command_line_async
	async spawn(ctx:ElementContext):Promise<void>{
		try{await ctx.services.launcher.spawn(shellParseArgv(this.command.value));}
		catch(error){ctx.error(this.errorText,String((error as Error)?.message??error));}
	}
	loadRc(rc:XfceRc,isDefault:boolean):void{
		this.command.loadRc(rc,isDefault);
		this.shown.loadRc(rc,isDefault);
		this.status=CommandStatus.Unchecked;
	}
	load(property:string,value:SettingValue):boolean{
		// update command
		if(this.command.load(property,value)){
			this.status=CommandStatus.Unchecked;
			return true;
		}
		// update shown
		return this.shown.load(property,value);
	}
}
