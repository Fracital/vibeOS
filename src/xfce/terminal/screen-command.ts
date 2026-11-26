// xfce4-terminal c99590fe terminal-screen.c: command, environment, title, and
// child exit calculations. Guest shell discovery is injected, not host OS.
// SPDX-License-Identifier: GPL-2.0-or-later
import {shellParseArgv,TitleMode,type TabAttr} from './options.ts';
export interface GuestIdentity {
	env:Readonly<Record<string,string>>;
	uid:number;euid:number;gid:number;egid:number;
	loginShell?:string;
	executable(path:string):Promise<boolean>;
}
export interface ChildCommand {file:string;argv:string[]}
const shells=['/bin/sh','/bin/bash','/usr/bin/bash','/bin/dash','/usr/bin/dash','/bin/zsh','/usr/bin/zsh',
	'/bin/tcsh','/usr/bin/tcsh','/bin/csh','/usr/bin/csh','/bin/ksh','/usr/bin/ksh'];
function basename(path:string):string {
	if(!path)return '.';
	const clean=path.replace(/\/+$/,'');return clean?clean.slice(clean.lastIndexOf('/')+1):'/';
}
export async function getChildCommand(tab:TabAttr,identity:GuestIdentity,login:boolean,runCustom:boolean,custom:string|null):Promise<ChildCommand>{
	if(tab.command!==null)return {file:tab.command[0],argv:[...tab.command]};
	let file:string|undefined,argv:string[]=[];
	if(runCustom){
		try{argv=shellParseArgv(custom??'');}
		catch(e){if(!custom?.trim())throw new Error('Empty custom command in the terminal preferences');throw e;}
		file=argv[0];
	}else{
		if(identity.euid===identity.uid&&identity.egid===identity.gid&&identity.env.SHELL&&await identity.executable(identity.env.SHELL))file=identity.env.SHELL;
		if(!file&&identity.loginShell&&await identity.executable(identity.loginShell))file=identity.loginShell;
		if(!file)for(const path of shells)if(await identity.executable(path)){file=path;break;}
		if(!file)throw new Error('Unable to determine your login shell.');
	}
	argv[0]=(login?'-':'')+basename(file);
	return {file,argv};
}
export function getChildEnvironment(env:Readonly<Record<string,string>>,display?:{type:'x11'|'wayland';name:string;windowId?:string}):Record<string,string>{
	const result:Record<string,string>={};
	const omit=new Set(['COLUMNS','LINES','WINDOWID','GNOME_DESKTOP_ICON','COLORTERM','DISPLAY','WAYLAND_DISPLAY','TERM']);
	for(const [name,value] of Object.entries(env))if(!omit.has(name))Object.defineProperty(result,name,{value,writable:true,enumerable:true,configurable:true});
	result.COLORTERM='xfce4-terminal';
	if(display?.type==='x11'){
		if(display.windowId!==undefined)result.WINDOWID=display.windowId;
		result.DISPLAY=display.name;
	}else if(display?.type==='wayland')result.WAYLAND_DISPLAY=display.name;
	return result;
}
export function parseTitle(format:string|null,sessionId:number,cwd:string|null,vteTitle:string|null):string {
	let result='';
	for(let i=0;i<(format??'').length;i++){
		const c=format![i];
		if(c!=='%'){result+=c;continue;}
		switch(format![i+1]){
			case '#':result+=String(sessionId>>>0);i++;break;
			case 'd':if(cwd!==null)result+=basename(cwd);i++;break;
			case 'D':result+=cwd??'';i++;break;
			case 'w':result+=vteTitle??'Untitled';i++;break;
			default:result+='%';
		}
	}return result;
}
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
export function childExit(status:number,hold:boolean,showRelaunch:boolean):{destroy:boolean;message?:string}{
	if(!hold)return {destroy:true};
	if(!showRelaunch)return {destroy:false};
	const sig=status&0x7f;
	return {destroy:false,message:sig===0?'The child process exited normally with status '+((status>>>8)&255)+'.':
		sig!==0x7f?'The child process was aborted by signal '+sig+'.':'The child process was aborted.'};
}
