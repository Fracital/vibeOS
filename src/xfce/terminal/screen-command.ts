// xfce4-terminal 1.2.0 bcc92696 terminal/terminal-screen.c: the pure parts
// of terminal_screen_get_child_command, terminal_screen_get_child_environment,
// terminal_screen_parse_title, terminal_screen_get_title and the relaunch
// bar message of terminal_screen_vte_child_exited. Guest shell discovery
// is injected (GuestIdentity), never the host OS.
// Copyright (c) 2004-2007 os-cillation e.K., Benedikt Meurer.
// SPDX-License-Identifier: GPL-2.0-or-later
import {shellParseArgv,ShellParseError,ShellError,TitleMode,type TabAttr} from './options.ts';
export interface GuestIdentity {
	env:Readonly<Record<string,string>>;
	uid:number;euid:number;gid:number;egid:number;
	// getpwuid (getuid ())->pw_shell
	loginShell?:string;
	// g_access (path, X_OK) == 0
	executable(path:string):Promise<boolean>;
}
export interface ChildCommand {file:string;argv:string[]}
// a GError the caller shows under "Failed to execute child"; message is
// null when GLib returned FALSE without setting one
export class ChildCommandError extends Error {
	readonly detail:string|null;
	constructor(detail:string|null){super(detail??'');this.detail=detail;}
}
const shells=['/bin/sh','/bin/bash','/usr/bin/bash','/bin/dash','/usr/bin/dash','/bin/zsh','/usr/bin/zsh',
	'/bin/tcsh','/usr/bin/tcsh','/bin/csh','/usr/bin/csh','/bin/ksh','/usr/bin/ksh'];
// g_path_get_basename
export function basename(path:string):string {
	if(!path)return '.';
	const clean=path.replace(/\/+$/,'');return clean?clean.slice(clean.lastIndexOf('/')+1):'/';
}
// terminal_screen_get_child_command; custom is screen->custom_command
// (from -x or -e), login/runCustom/customCommand the preferences
export async function getChildCommand(custom:readonly string[]|null,identity:GuestIdentity,login:boolean,runCustom:boolean,customCommand:string|null):Promise<ChildCommand>{
	if(custom!==null)return {file:custom[0],argv:[...custom]};
	let file:string|undefined,argv:string[]|null=null;
	if(runCustom){
		// g_shell_parse_argv (NULL) fails its g_return_val_if_fail without an error
		if(customCommand===null)throw new ChildCommandError(null);
		try{argv=shellParseArgv(customCommand);}
		catch(e){
			if(e instanceof ShellParseError&&e.code===ShellError.EmptyString)throw new ChildCommandError('Empty custom command in the terminal preferences');
			throw new ChildCommandError(e instanceof Error?e.message:String(e));
		}
		file=argv[0];
	}else{
		// $SHELL only in non-setuid mode and when it is executable
		if(identity.euid===identity.uid&&identity.egid===identity.gid){
			const shell=identity.env.SHELL;
			if(shell!==undefined&&await identity.executable(shell))file=shell;
		}
		if(file===undefined){
			if(identity.loginShell!==undefined&&await identity.executable(identity.loginShell))file=identity.loginShell;
			else{
				for(const path of shells)if(await identity.executable(path)){file=path;break;}
				if(file===undefined)throw new ChildCommandError('Unable to determine your login shell.');
			}
		}
	}
	argv??=[''];
	argv[0]=(login?'-':'')+basename(file);
	return {file,argv};
}
// terminal_screen_get_child_environment. The wasm build has neither
// ENABLE_X11 nor ENABLE_WAYLAND, so WINDOWID, DISPLAY and WAYLAND_DISPLAY
// are never added back.
export function getChildEnvironment(env:Readonly<Record<string,string>>):Record<string,string>{
	const result:Record<string,string>={};
	const omit=new Set(['COLUMNS','LINES','WINDOWID','GNOME_DESKTOP_ICON','COLORTERM','DISPLAY','WAYLAND_DISPLAY','TERM']);
	for(const [name,value] of Object.entries(env))if(!omit.has(name))Object.defineProperty(result,name,{value,writable:true,enumerable:true,configurable:true});
	result.COLORTERM='xfce4-terminal';
	return result;
}
// terminal_screen_parse_title
export function parseTitle(format:string|null,sessionId:number,cwd:string|null,vteTitle:string|null):string {
	let result='';
	if(format===null)return result;
	for(let i=0;i<format.length;i++){
		const c=format[i];
		if(c!=='%'){result+=c;continue;}
		switch(format[i+1]){
			case '#':result+=String(sessionId>>>0);i++;break;
			case 'd':if(cwd!==null)result+=basename(cwd);i++;break;
			case 'D':result+=cwd??'';i++;break;
			case 'w':result+=vteTitle??'Untitled';i++;break;
			default:result+='%';
		}
	}return result;
}
// terminal_screen_get_title
export function screenTitle(tab:TabAttr,sessionId:number,cwd:string|null,vteTitle:string|null,initial:string|null,mode:TitleMode):string{
	const parse=(s:string|null)=>parseTitle(s,sessionId,cwd,vteTitle);
	if(tab.title)return parse(tab.title);
	const base=parse(tab.initial_title??initial),m=tab.dynamic_title_mode===TitleMode.Default?mode:tab.dynamic_title_mode;
	switch(m){
		case TitleMode.Replace:return vteTitle??base;
		case TitleMode.Prepend:return vteTitle===null?base:vteTitle+' - '+base;
		case TitleMode.Append:return vteTitle===null?base:base+' - '+vteTitle;
		case TitleMode.Hide:return base;
		default:throw new Error('Invalid terminal title mode');
	}
}
// terminal_screen_vte_child_exited: destroy the screen, or the relaunch bar message
export function childExit(status:number,hold:boolean,showRelaunch:boolean):{destroy:boolean;message?:string}{
	if(!hold)return {destroy:true};
	if(!showRelaunch)return {destroy:false};
	const sig=status&0x7f;
	return {destroy:false,message:sig===0?'The child process exited normally with status '+((status>>>8)&255)+'.':
		sig!==0x7f?'The child process was aborted by signal '+sig+'.':'The child process was aborted.'};
}
