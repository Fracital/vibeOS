// GTK 3.24 gtk/gtkapplication.c window bookkeeping and the process side of
// g_application_run for a native port that runs as a kernel CLI process.
// Copyright (C) 2010 Codethink Limited, Ryan Lortie <desrt@desrt.ca>.
// SPDX-License-Identifier: LGPL-2.1-or-later
//
// The kernel owns the process: a guest exec of mousepad or Thunar, a
// desktop launcher, xfce4-session and D-Bus activation all reach the same
// run(). A primary keeps the PID alive while it holds windows; a remote
// forwards its command line and exits with the primary's status.
import type {NativeCliInvocation,NativeCliProcess,NativeCliResult,NativeCliViewHost,NativeCliWindow} from './cli';
import type {NativeCloseGeometry,NativeViewOptions} from './nativePorts';
import type {ProgramMessage} from '../shell';
import type {GApplication,GApplicationEnvironment,ParseCommandLine,PlatformData} from './gapplication';
import {g_application_options_new,g_application_set_version,parseCommandLine,type GApplicationOptions} from './gapplicationOptions';
import {g_option_runtime_new} from './goption';

const encoder=new TextEncoder();

export interface GtkWindowRecord {
	readonly window:NativeCliWindow;
	readonly id:number;
}
// gtk_application_add_window, remove_window, get_windows, get_active_window
// and get_window_by_id. Windows are kept most recently focused first.
export class GtkApplicationWindows {
	private readonly list:GtkWindowRecord[]=[];
	private lastId=0;
	readonly app:GApplication;
	private readonly view:NativeCliViewHost|undefined;
	constructor(app:GApplication,view:NativeCliViewHost|undefined){this.app=app;this.view=view;}
	get available():boolean{return !!this.view?.openWindow;}
	// a toplevel belongs to the application from map to destroy, and holds it
	async open(options:NativeViewOptions,receive:(message:ProgramMessage)=>void|Promise<void>,onDelete:(record:GtkWindowRecord,geometry?:NativeCloseGeometry)=>void|Promise<void>):Promise<GtkWindowRecord>{
		if(!this.view?.openWindow)throw Error('cannot open display: no native display for this process');
		let record:GtkWindowRecord|undefined;
		const window=await this.view.openWindow(options,receive,geometry=>record?onDelete(record,geometry):undefined);
		record={window,id:++this.lastId};
		this.list.unshift(record);
		this.app.hold();
		return record;
	}
	// gtk_application_remove_window, from GtkWindow destroy
	async remove(record:GtkWindowRecord):Promise<void>{
		const i=this.list.indexOf(record);if(i<0)return;
		this.list.splice(i,1);
		try{await record.window.close();}finally{this.app.release();}
	}
	// gtk_window_present moves the window to the front of the list, as the
	// focus-in handler (gtk_application_focus_in_event_cb) does in GTK
	focused(record:GtkWindowRecord):void{
		const i=this.list.indexOf(record);if(i<=0)return;
		this.list.splice(i,1);this.list.unshift(record);
	}
	get windows():readonly GtkWindowRecord[]{return this.list;}
	get activeWindow():GtkWindowRecord|undefined{return this.list[0];}
	byId(id:number):GtkWindowRecord|undefined{return this.list.find(record=>record.id===id);}
	async closeAll():Promise<void>{for(const record of [...this.list])await this.remove(record);}
}

// The environment a GApplication sees for one kernel invocation.
export async function processEnvironment(io:NativeCliInvocation,process:NativeCliProcess|undefined):Promise<GApplicationEnvironment>{
	let bus:GApplicationEnvironment['bus']=null;
	// g_bus_get_sync failing makes a GApplication non-unique, not fatal
	if(process)try{bus=await process.connectBus();}catch{bus=null;}
	return {
		cwd:io.cwd,env:io.env,bus,
		output:{stdout:text=>io.stdout(encoder.encode(text)),stderr:text=>io.stderr(encoder.encode(text))},
	};
}

// g_application_run for the invocation; the kernel reaps the PID with the
// returned status. A signal the port does not handle ends the run through
// io.signal, which the runtime turns into the signal wait status.
export async function runGApplication(io:NativeCliInvocation,app:GApplication):Promise<NativeCliResult>{
	const status=await app.run(io.argv);
	return {code:status&0xff};
}

// g_application_parse_command_line for one run: the option groups are
// rebuilt per parse because GLib parses each GApplication's options once.
export function gOptionParser(configure:(options:GApplicationOptions)=>void):ParseCommandLine{
	return (app,argv)=>{
		const options=g_application_options_new(app.applicationId,app.flags);
		g_application_set_version(options,app.version);
		configure(options);
		const runtime=g_option_runtime_new();
		const result=parseCommandLine(options,argv,runtime);
		const text={stdout:runtime.stdout,stderr:runtime.stderr};
		if(result.exitStatus!==null)return {...text,exit:result.exitStatus};
		return {...text,options:(result.options??[]) as PlatformData,argv:result.arguments,flags:options.flags,applicationId:options.applicationId};
	};
}
