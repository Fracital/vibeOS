// xfce4-terminal 1.2.0 bcc92696 terminal/terminal-screen.c, worker half:
// the child process of one TerminalScreen (tab). The VTE widget, its PTY
// reader and the relaunch bar live in screen.view.ts; this half owns the
// guest PTY, the child command and environment, the working directory
// and the child's signals. The VTE parts it carries out are those of
// vte_terminal_spawn_async (merge_environ, src/spawn.cc) and
// Terminal::terminate_child (src/vte.cc) of VTE 0.76.6.
// Copyright (c) 2004-2007 os-cillation e.K., Benedikt Meurer.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Worker functions, in upstream order: terminal_screen_init (the
// working_directory, session_id and pid fields), terminal_screen_finalize
// (close), terminal_screen_vte_child_exited and terminal_screen_vte_eof
// (forwarded; the view destroys or holds the tab),
// terminal_screen_spawn_async_cb, terminal_screen_new,
// terminal_screen_launch_child, terminal_screen_get_working_directory,
// terminal_screen_set_working_directory, terminal_screen_get_restart_command,
// terminal_screen_send_signal. Everything else in terminal-screen.c is
// page code. utempter_add_record is skipped: the wasm build has no
// HAVE_LIBUTEMPTER.
import type {GuestPty,GuestPtyService} from '../../vgtk/platform/types';
import type {ScreenId,WindowId} from './protocol.ts';
import {newTabAttr,type TabAttr} from './options.ts';
import {getChildCommand,getChildEnvironment,ChildCommandError,type GuestIdentity} from './screen-command.ts';
import {TerminalPty,type PtySize} from './vte/pty.ts';

// VTE_TERMINFO_NAME and VTE_VERSION_NUMERIC of VTE 0.76.6
const VTE_TERMINFO_NAME='xterm-256color',VTE_VERSION_NUMERIC=7606;
const SIGHUP=1;

export interface ScreenChildPreferences {
	commandLoginShell:boolean;runCustomCommand:boolean;customCommand:string|null;
}
export interface ScreenServices {
	pty:GuestPtyService;
	// the xfce4-terminal process environment (g_listenv / g_get_environ)
	env:Readonly<Record<string,string>>;
	identity():Promise<GuestIdentity>;
	preferences():Promise<ScreenChildPreferences>;
	readlink?(path:string):Promise<string>;
	readFile(path:string):Promise<Uint8Array>;
	signal(pid:number,signal:number):Promise<void>;
	// this process, for getpgid (getpid ())
	pid?:number;
}
export interface ScreenEvents {
	ptyReady(screen:TerminalScreen,pid:number,erase:number|undefined):void;
	data(screen:TerminalScreen,bytes:Uint8Array):void;
	childExited(screen:TerminalScreen,status:number):void;
	eof(screen:TerminalScreen):void;
	// xfce_dialog_show_error (..., _("Failed to execute child")); detail null without a GError
	error(screen:TerminalScreen,detail:string|null):void;
}

let screenLastSessionId=0;

// vte merge_environ: the parent environment (inherit is on: no
// VTE_SPAWN_NO_PARENT_ENVV), TERM, then envp, then VTE_VERSION, COLORTERM
// and PWD that envp cannot replace
export function vteMergeEnviron(parent:Readonly<Record<string,string>>,envp:Readonly<Record<string,string>>,cwd:string|null):Record<string,string> {
	const table:Record<string,string>={};
	const put=(name:string,value:string)=>Object.defineProperty(table,name,{value,writable:true,enumerable:true,configurable:true});
	for(const [name,value] of Object.entries(parent))put(name,value);
	put('TERM',VTE_TERMINFO_NAME);
	for(const [name,value] of Object.entries(envp))put(name,value);
	put('VTE_VERSION',String(VTE_VERSION_NUMERIC));
	put('COLORTERM','truecolor');
	if(cwd!==null)put('PWD',cwd);
	return table;
}

// /proc/PID/stat field 5
async function getpgid(services:ScreenServices,pid:number):Promise<number> {
	try{
		const stat=new TextDecoder().decode(await services.readFile('/proc/'+pid+'/stat'));
		const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
		const pgrp=Number(fields[2]);
		return Number.isSafeInteger(pgrp)?pgrp:-1;
	}catch{return -1;}
}

export class TerminalScreen {
	readonly id:ScreenId;
	windowId:WindowId;
	readonly sessionId:number;
	// screen->custom_command, screen->hold and the rest of the TabAttr
	readonly attr:TabAttr;
	workingDirectory:string;
	pid=-1;
	private exited=false;
	private pty?:TerminalPty;
	private guest?:GuestPty;
	private size?:PtySize;
	private closed=false;
	private readonly services:ScreenServices;
	private readonly events:ScreenEvents;
	// terminal_screen_init and terminal_screen_new; currentDir is g_get_current_dir ()
	constructor(id:ScreenId,windowId:WindowId,attr:TabAttr|null,currentDir:string,services:ScreenServices,events:ScreenEvents){
		this.id=id;this.windowId=windowId;this.services=services;this.events=events;
		this.sessionId=++screenLastSessionId;
		this.attr={...newTabAttr(),...attr,command:attr?.command?[...attr.command]:null};
		this.workingDirectory=currentDir;
		if(this.attr.directory!==null)this.setWorkingDirectory(this.attr.directory);
	}
	get launched():boolean{return this.pty!==undefined;}
	// the VTE allocation: the first one starts the child
	async resize(size:PtySize):Promise<void> {
		this.size={...size};
		if(!this.pty){await this.launchChild();return;}
		this.pty.resize(size);
	}
	// terminal_screen_launch_child
	async launchChild():Promise<void> {
		if(this.closed||!this.size)return;
		const services=this.services;
		let command;
		try{
			const [prefs,identity]=await Promise.all([services.preferences(),services.identity()]);
			command=await getChildCommand(this.attr.command,identity,prefs.commandLoginShell,prefs.runCustomCommand,prefs.customCommand);
		}catch(error){
			this.events.error(this,error instanceof ChildCommandError?error.detail:error instanceof Error?error.message:String(error));
			return;
		}
		if(this.closed)return;
		const env=vteMergeEnviron(services.env,getChildEnvironment(services.env),this.workingDirectory);
		// a relaunch replaces the PTY of the exited child
		const previous=this.pty;
		this.exited=false;
		const pty=new TerminalPty({
			spawn:async(argv,options,handlers)=>{
				const guest=await services.pty.spawn(argv,options,handlers);
				this.guest=guest;
				return guest;
			},
		},{
			data:bytes=>{if(this.pty===pty)this.events.data(this,bytes.slice());},
			exit:status=>{if(this.pty===pty){this.exited=true;this.events.childExited(this,status);}},
			end:()=>{if(this.pty===pty)this.events.eof(this);},
			error:error=>{if(this.pty===pty)this.events.error(this,error instanceof Error?error.message:String(error));},
		});
		this.pty=pty;
		await previous?.close();
		try{
			// G_SPAWN_SEARCH_PATH | G_SPAWN_FILE_AND_ARGV_ZERO: command is the file, argv keeps argv[0]
			await pty.open(command.argv,{...this.size,executable:command.file,cwd:this.workingDirectory,env,callerPid:services.pid});
		}catch{
			// TerminalPty reported the spawn error through events.error (terminal_screen_spawn_async_cb)
			return;
		}
		if(this.pty!==pty||!this.guest)return;
		// terminal_screen_spawn_async_cb
		this.pid=this.guest.pid;
		let erase:number|undefined;
		try{erase=await this.guest.getEraseChar();}catch{}
		this.events.ptyReady(this,this.pid,erase);
	}
	write(bytes:Uint8Array):void{this.pty?.write(bytes);}
	async setReadEnabled(enabled:boolean):Promise<void>{await this.guest?.setReadEnabled(enabled);}
	// terminal_screen_get_working_directory (terminal_util_get_process_cwd).
	// The VTE OSC 7 URI is page state: the view passes it as currentDirectory.
	async getWorkingDirectory(currentDirectory?:string|null):Promise<string> {
		let cwd:string|null=null;
		if(currentDirectory!=null)cwd=currentDirectory;
		else if(this.pid>=0&&this.services.readlink){
			try{
				const link=await this.services.readlink('/proc/'+this.pid+'/cwd');
				if(link.length>0&&link[0]==='/')cwd=link;
			}catch{}
		}
		if(cwd!==null)this.workingDirectory=cwd;
		return this.workingDirectory;
	}
	// terminal_screen_set_working_directory
	setWorkingDirectory(directory:string):void{this.workingDirectory=directory;}
	// terminal_screen_get_restart_command: g_slist_prepend order, so the
	// arguments come reversed, as upstream returns them
	async getRestartCommand():Promise<string[]> {
		const result:string[]=[];
		if(this.attr.command!==null)result.unshift(this.attr.command.join(' '),'-e');
		if(this.attr.title!==null)result.unshift(this.attr.title,'--title');
		result.unshift(await this.getWorkingDirectory(),'--working-directory');
		if(this.attr.hold)result.unshift('--hold');
		return result;
	}
	// tcgetpgrp (vte_pty_get_fd (pty)): TIOCGPGRP on the PTY master. The
	// session PTY (proc-kernel.mjs foregroundPty) can answer it, but the
	// GuestPty of vgtk/platform/types.ts carries no such call yet, so this
	// reads an optional tcgetpgrp and is -1 without it, as tcgetpgrp fails
	private async tcgetpgrp():Promise<number> {
		const guest=this.guest as (GuestPty&{tcgetpgrp?():Promise<number>})|undefined;
		if(!guest?.tcgetpgrp)return -1;
		try{
			const pgrp=await guest.tcgetpgrp();
			return Number.isSafeInteger(pgrp)&&pgrp>0?pgrp:-1;
		}catch{return -1;}
	}
	// terminal_screen_has_foreground_process
	async hasForegroundProcess():Promise<boolean> {
		if(this.pid===-1||!this.guest)return false;
		const fgpid=await this.tcgetpgrp();
		if(fgpid===-1||fgpid===this.pid)return false;
		return true;
	}
	// terminal_screen_send_signal: kill (fgpid, signum) for a foreground
	// group other than the child itself
	async sendSignal(signum:number):Promise<void> {
		if(this.pid<=0||!Number.isInteger(signum)||signum<1||signum>31)return;
		const fgpid=await this.tcgetpgrp();
		if(fgpid!==-1&&fgpid!==this.pid)await this.services.signal(fgpid,signum);
	}
	// vte Terminal::terminate_child, then the PTY close of terminal_screen_finalize
	async close():Promise<void> {
		if(this.closed)return;
		this.closed=true;
		const services=this.services,pid=this.pid;
		if(pid>0&&!this.exited){
			const pgrp=await getpgid(services,pid);
			const own=services.pid!==undefined?await getpgid(services,services.pid):-1;
			if(pgrp!==-1&&pgrp!==own)await services.signal(-pgrp,SIGHUP).catch(()=>undefined);
			await services.signal(pid,SIGHUP).catch(()=>undefined);
		}
		this.pid=-1;
		const pty=this.pty;this.pty=undefined;this.guest=undefined;
		await pty?.close();
	}
}
