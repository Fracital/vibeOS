// GLib 2.86.0 gio/gapplicationimpl-dbus.c, gio/gactiongroupexporter.c,
// gio/gdbusactiongroup.c (sync only), gio/gapplicationcommandline.c and the
// run/register/hold/activate/open paths of gio/gapplication.c.
// Copyright (C) 2010 Codethink Limited, Ryan Lortie <desrt@desrt.ca>.
// SPDX-License-Identifier: LGPL-2.1-or-later
//
// This is the wire protocol a GtkApplication speaks, so a JS primary
// answers a wasm remote (and the other way round) exactly as two GLib
// processes would. Unix fd passing of stdin with CommandLine is not
// available on the vibeOS bus, so a remote sends no fd list, as GLib does
// off G_OS_UNIX; get_stdin then returns null in the primary.
import type {Bus,BusHandler,Unsubscribe,Variant} from './types';
import {GSimpleActionGroup,type GActionGroup,type GVariant} from './gaction';

// GApplicationFlags (gioenums.h)
export const G_APPLICATION_FLAGS_NONE=0,G_APPLICATION_IS_SERVICE=1<<0,G_APPLICATION_IS_LAUNCHER=1<<1,
	G_APPLICATION_HANDLES_OPEN=1<<2,G_APPLICATION_HANDLES_COMMAND_LINE=1<<3,G_APPLICATION_SEND_ENVIRONMENT=1<<4,
	G_APPLICATION_NON_UNIQUE=1<<5,G_APPLICATION_CAN_OVERRIDE_APP_ID=1<<6,G_APPLICATION_ALLOW_REPLACEMENT=1<<7,
	G_APPLICATION_REPLACE=1<<8;
// GBusNameOwnerFlags and the RequestName replies (dbus-protocol.h)
const G_BUS_NAME_OWNER_FLAGS_ALLOW_REPLACEMENT=1,G_BUS_NAME_OWNER_FLAGS_REPLACE=2,G_BUS_NAME_OWNER_FLAGS_DO_NOT_QUEUE=4;
const DBUS_REQUEST_NAME_REPLY_EXISTS=3;
const DBUS_SERVICE_DBUS='org.freedesktop.DBus',DBUS_PATH_DBUS='/org/freedesktop/DBus',DBUS_INTERFACE_DBUS='org.freedesktop.DBus';
const DBUS_INTERFACE_PROPERTIES='org.freedesktop.DBus.Properties';
const G_DBUS_ERROR='org.freedesktop.DBus.Error.';
export const COMMAND_LINE_PATH='/org/gtk/Application/CommandLine';

export type PlatformData=[string,Variant][];
// exit () from inside the application (gtk_init without a display, for
// one): g_application_run returns this status without its own cleanup
export class GProcessExit extends Error {
	readonly status:number;
	constructor(status:number){super('exit '+status);this.status=status;}
}
export class GDBusError extends Error {
	constructor(code:string,message:string){super(message);this.name=G_DBUS_ERROR+code;}
}

const encoder=new TextEncoder(),decoder=new TextDecoder();
// g_variant_new_bytestring keeps the terminating nul inside the 'ay'
export const bytestring=(value:string):number[]=>[...encoder.encode(value),0];
export function readBytestring(value:unknown):string{
	const bytes=value instanceof Uint8Array?value:Array.isArray(value)?Uint8Array.from(value as number[]):new Uint8Array();
	const end=bytes.indexOf(0);
	return decoder.decode(end<0?bytes:bytes.subarray(0,end));
}
export const lookupPlatformData=(data:PlatformData,key:string):Variant|undefined=>data.find(([name])=>name===key)?.[1];

// g_dbus_error_new_for_dbus_error: a remote error's GError message carries
// the D-Bus error name; g_application_impl_cmdline_done prints that message
export function gerrorMessage(error:unknown):string{
	if(error instanceof Error&&/^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)+$/.test(error.name))return 'GDBus.Error:'+error.name+': '+error.message;
	return error instanceof Error?error.message:String(error);
}
// application_path_from_appid
export function applicationPathFromAppId(appid:string|null):string{
	if(appid===null)return '/org/gtk/Application/anonymous';
	return '/'+appid.replace(/\./g,'/').replace(/-/g,'_');
}
// g_application_id_is_valid
export function applicationIdIsValid(id:string):boolean{
	if(id.length>255||id.startsWith('.')||id.endsWith('.'))return false;
	const elements=id.split('.');
	return elements.length>=2&&elements.every(element=>element.length>0&&/^[A-Za-z0-9_-]+$/.test(element)&&!/^[0-9]/.test(element));
}

const xml={
	application:
		"<interface name='org.gtk.Application'><method name='Activate'><arg type='a{sv}' name='platform-data' direction='in'/></method>"+
		"<method name='Open'><arg type='as' name='uris' direction='in'/><arg type='s' name='hint' direction='in'/><arg type='a{sv}' name='platform-data' direction='in'/></method>"+
		"<method name='CommandLine'><arg type='o' name='path' direction='in'/><arg type='aay' name='arguments' direction='in'/><arg type='a{sv}' name='platform-data' direction='in'/><arg type='i' name='exit-status' direction='out'/></method>"+
		"<property name='Busy' type='b' access='read'/></interface>",
	freedesktop:
		"<interface name='org.freedesktop.Application'><method name='Activate'><arg type='a{sv}' name='platform-data' direction='in'/></method>"+
		"<method name='Open'><arg type='as' name='uris' direction='in'/><arg type='a{sv}' name='platform-data' direction='in'/></method>"+
		"<method name='ActivateAction'><arg type='s' name='action-name' direction='in'/><arg type='av' name='parameter' direction='in'/><arg type='a{sv}' name='platform-data' direction='in'/></method></interface>",
	commandLine:
		"<interface name='org.gtk.private.CommandLine'><method name='Print'><arg type='s' name='message' direction='in'/></method>"+
		"<method name='PrintError'><arg type='s' name='message' direction='in'/></method></interface>",
	actions:
		"<interface name='org.gtk.Actions'><method name='List'><arg type='as' name='list' direction='out'/></method>"+
		"<method name='Describe'><arg type='s' name='action_name' direction='in'/><arg type='(bgav)' name='description' direction='out'/></method>"+
		"<method name='DescribeAll'><arg type='a{s(bgav)}' name='descriptions' direction='out'/></method>"+
		"<method name='Activate'><arg type='s' name='action_name' direction='in'/><arg type='av' name='parameter' direction='in'/><arg type='a{sv}' name='platform_data' direction='in'/></method>"+
		"<method name='SetState'><arg type='s' name='action_name' direction='in'/><arg type='v' name='value' direction='in'/><arg type='a{sv}' name='platform_data' direction='in'/></method>"+
		"<signal name='Changed'><arg type='as' name='removals'/><arg type='a{sb}' name='enable_changes'/><arg type='a{sv}' name='state_changes'/><arg type='a{s(bgav)}' name='additions'/></signal></interface>",
	properties:
		"<interface name='org.freedesktop.DBus.Properties'><method name='Get'><arg type='s' name='interface_name' direction='in'/><arg type='s' name='property_name' direction='in'/><arg type='v' name='value' direction='out'/></method>"+
		"<method name='GetAll'><arg type='s' name='interface_name' direction='in'/><arg type='a{sv}' name='properties' direction='out'/></method>"+
		"<method name='Set'><arg type='s' name='interface_name' direction='in'/><arg type='s' name='property_name' direction='in'/><arg type='v' name='value' direction='in'/></method>"+
		"<signal name='PropertiesChanged'><arg type='s' name='interface_name'/><arg type='a{sv}' name='changed_properties'/><arg type='as' name='invalidated_properties'/></signal></interface>",
};

// gactiongroupexporter.c
type Description=[boolean,string,GVariant[]];
function describeAction(group:GActionGroup,name:string):Description{
	const query=group.queryAction(name);
	return [query?.enabled??false,query?.parameterType??'',query?.state?[query.state]:[]];
}
const ACTION_ADDED_EVENT=1,ACTION_REMOVED_EVENT=2,ACTION_STATE_CHANGED_EVENT=4,ACTION_ENABLED_CHANGED_EVENT=8;
export function exportActionGroup(bus:Bus,objectPath:string,group:GActionGroup,before?:(platformData:PlatformData)=>void,after?:(platformData:PlatformData)=>void):Unsubscribe{
	const pending=new Map<string,number>();
	let queued:ReturnType<typeof setTimeout>|undefined,live=true;
	// g_action_group_exporter_dispatch_events
	const dispatch=()=>{
		queued=undefined;
		const removes:string[]=[],enabled:[string,boolean][]=[],states:[string,GVariant][]=[],adds:[string,Description][]=[];
		for(const [name,events] of pending){
			if(events&ACTION_REMOVED_EVENT)removes.push(name);
			if(events&ACTION_ENABLED_CHANGED_EVENT)enabled.push([name,group.queryAction(name)?.enabled??false]);
			if(events&ACTION_STATE_CHANGED_EVENT){const state=group.queryAction(name)?.state;if(state)states.push([name,state]);}
			if(events&ACTION_ADDED_EVENT)adds.push([name,describeAction(group,name)]);
		}
		pending.clear();
		if(live)bus.emitSignal(objectPath,'org.gtk.Actions','Changed','asa{sb}a{sv}a{s(bgav)}',[removes,enabled,states,adds]);
	};
	const flush=()=>{if(queued!==undefined){clearTimeout(queued);dispatch();}};
	// g_action_group_exporter_set_events: one idle source per batch
	const setEvents=(name:string,events:number)=>{
		if(events)pending.set(name,events);else pending.delete(name);
		if(pending.size&&queued===undefined)queued=setTimeout(dispatch,0);
		if(!pending.size&&queued!==undefined){clearTimeout(queued);queued=undefined;}
	};
	const disconnect=group.connect({
		actionAdded:name=>setEvents(name,(pending.get(name)??0)|ACTION_ADDED_EVENT),
		actionRemoved:name=>{
			let mask=pending.get(name)??0;
			if(mask&ACTION_ADDED_EVENT)mask&=~ACTION_ADDED_EVENT;
			else mask=(mask|ACTION_REMOVED_EVENT)&~(ACTION_STATE_CHANGED_EVENT|ACTION_ENABLED_CHANGED_EVENT);
			setEvents(name,mask);
		},
		actionStateChanged:name=>{const mask=pending.get(name)??0;setEvents(name,mask&ACTION_ADDED_EVENT?mask:mask|ACTION_STATE_CHANGED_EVENT);},
		actionEnabledChanged:name=>{const mask=pending.get(name)??0;setEvents(name,mask&ACTION_ADDED_EVENT?mask:mask|ACTION_ENABLED_CHANGED_EVENT);},
	});
	const invalid=(text:string)=>new GDBusError('InvalidArgs',text);
	// org_gtk_Actions_method_call
	const unexport=bus.exportObject(objectPath,'org.gtk.Actions',{
		List:()=>{flush();return [group.listActions()];},
		Describe:([name])=>{
			flush();
			if(!group.hasAction(String(name)))throw invalid("The named action ('"+name+"') does not exist.");
			return [describeAction(group,String(name))];
		},
		DescribeAll:()=>{flush();return [group.listActions().map(name=>[name,describeAction(group,name)])];},
		Activate:async([name,parameters,platformData])=>{
			flush();
			const parameter=(parameters as GVariant[])[0]??null,query=group.queryAction(String(name));
			if(!query)throw invalid('Unknown action \u2018'+name+'\u2019');
			if(!(query.parameterType===null&&parameter===null||query.parameterType!==null&&parameter!==null&&parameter.signature===query.parameterType))
				throw invalid('Invalid parameter for action \u2018'+name+'\u2019: expected type '+(query.parameterType??'()')+' but got type '+(parameter?.signature??'()'));
			before?.(platformData as PlatformData);
			try{await group.activateAction(String(name),parameter,platformData);}finally{after?.(platformData as PlatformData);}
			return [];
		},
		SetState:async([name,value,platformData])=>{
			flush();
			const query=group.queryAction(String(name)),state=value as GVariant;
			if(!query)throw invalid('Unknown action \u2018'+name+'\u2019');
			if(query.stateType===null)throw invalid('Cannot change state of action \u2018'+name+'\u2019 as it is stateless');
			if(state.signature!==query.stateType)throw invalid('Invalid state for action \u2018'+name+'\u2019: expected type '+query.stateType+' but got type '+state.signature);
			before?.(platformData as PlatformData);
			try{await group.changeActionState(String(name),state,platformData);}finally{after?.(platformData as PlatformData);}
			return [];
		},
	},{methods:{
		List:{inSignature:'',outSignature:'as'},Describe:{inSignature:'s',outSignature:'(bgav)'},DescribeAll:{inSignature:'',outSignature:'a{s(bgav)}'},
		Activate:{inSignature:'sava{sv}',outSignature:''},SetState:{inSignature:'sva{sv}',outSignature:''},
	},introspectionXml:xml.actions});
	return ()=>{live=false;if(queued!==undefined)clearTimeout(queued);queued=undefined;pending.clear();disconnect();unexport();};
}

// gapplicationcommandline.c. The base object is the local invocation;
// GDBusCommandLine below overrides print, printerr and done.
export interface CommandLineOutput {stdout(text:string):void|Promise<void>;stderr(text:string):void|Promise<void>}
export class GApplicationCommandLine {
	readonly arguments:string[];
	readonly options:PlatformData;
	readonly platformData:PlatformData;
	private exitStatus=0;
	private doneCalled=false;
	private readonly output:CommandLineOutput|undefined;
	constructor(argumentsValue:unknown[],options:PlatformData|null,platformData:PlatformData,output?:CommandLineOutput){
		this.output=output;
		this.arguments=argumentsValue.map(readBytestring);
		this.options=options??[];
		this.platformData=platformData;
	}
	get isRemote():boolean{return false;}
	// g_application_command_line_get_cwd
	getCwd():string|null{const value=lookupPlatformData(this.platformData,'cwd');return value?readBytestring(value.value):null;}
	getEnviron():string[]{const value=lookupPlatformData(this.platformData,'environ');return value?(value.value as unknown[]).map(readBytestring):[];}
	// g_application_command_line_getenv
	getenv(name:string):string|null{
		for(const entry of this.getEnviron())if(entry.startsWith(name+'='))return entry.slice(name.length+1);
		return null;
	}
	getOptionsDict():PlatformData{return this.options;}
	getStdin():null{return null;}
	print(text:string):void|Promise<void>{return this.output?.stdout(text);}
	printerr(text:string):void|Promise<void>{return this.output?.stderr(text);}
	getExitStatus():number{return this.exitStatus;}
	setExitStatus(status:number):void{this.exitStatus=status|0;}
	// g_application_command_line_done: idempotent, the status is final after it
	done():void{if(this.doneCalled)return;this.doneCalled=true;this.onDone();}
	protected onDone():void{}
	get isDone():boolean{return this.doneCalled;}
	// g_application_command_line_create_file_for_arg: g_file_new_for_commandline_arg_and_cwd
	createFileForArg(arg:string):string{
		if(/^[A-Za-z][A-Za-z0-9+.-]*:/.test(arg))return arg;
		const cwd=this.getCwd()??'/';
		const path=arg.startsWith('/')?arg:(cwd.endsWith('/')?cwd:cwd+'/')+arg;
		return 'file://'+canonicalizePath(path).split('/').map(segment=>encodeURIComponent(segment).replace(/%2B/g,'+').replace(/%40/g,'@').replace(/%24/g,'$').replace(/%26/g,'&').replace(/%3D/g,'=').replace(/%2C/g,',').replace(/%3B/g,';').replace(/%3A/g,':')).join('/');
	}
}
// g_canonicalize_filename, without symlink resolution, as GLib does
export function canonicalizePath(path:string):string{
	const out:string[]=[];
	for(const part of path.split('/')){
		if(!part||part==='.')continue;
		if(part==='..'){out.pop();continue;}
		out.push(part);
	}
	return '/'+out.join('/');
}

// GDBusCommandLine (gapplicationimpl-dbus.c)
class GDBusCommandLine extends GApplicationCommandLine {
	private readonly bus:Bus;
	private readonly sender:string;
	private readonly objectPath:string;
	private readonly reply:(status:number)=>void;
	constructor(argumentsValue:unknown[],platformData:PlatformData,bus:Bus,sender:string,objectPath:string,reply:(status:number)=>void){
		const options=lookupPlatformData(platformData,'options');
		super(argumentsValue,options?options.value as PlatformData:null,platformData);
		this.bus=bus;this.sender=sender;this.objectPath=objectPath;this.reply=reply;
	}
	override get isRemote():boolean{return true;}
	// g_dbus_command_line_print_literal: fire and forget, ordered before the reply
	override print(text:string):void{void this.bus.call(this.sender,this.objectPath,'org.gtk.private.CommandLine','Print','s',[text]).catch(()=>{});}
	override printerr(text:string):void{void this.bus.call(this.sender,this.objectPath,'org.gtk.private.CommandLine','PrintError','s',[text]).catch(()=>{});}
	protected override onDone():void{this.reply(this.getExitStatus());}
}

// The GApplication class vfuncs a port overrides. Each returns or awaits
// the same thing as its C counterpart; the defaults are g_application_real_*.
export interface GApplicationClass {
	startup?(app:GApplication):void|Promise<void>;
	shutdown?(app:GApplication):void|Promise<void>;
	activate?(app:GApplication):void|Promise<void>;
	open?(app:GApplication,files:string[],hint:string):void|Promise<void>;
	commandLine?(app:GApplication,cmdline:GApplicationCommandLine):number|Promise<number>;
	// return a non-negative exit status to stop, -1 to continue
	handleLocalOptions?(app:GApplication,options:PlatformData):number|Promise<number>;
	// returns true when it handled the command line and set the status
	localCommandLine?(app:GApplication,args:{argv:string[];status:number}):boolean|Promise<boolean>;
	addPlatformData?(app:GApplication,builder:PlatformData):void;
	beforeEmit?(app:GApplication,platformData:PlatformData):void;
	afterEmit?(app:GApplication,platformData:PlatformData):void;
	dbusRegister?(app:GApplication,bus:Bus,objectPath:string):void|Promise<void>;
	dbusUnregister?(app:GApplication,bus:Bus,objectPath:string):void|Promise<void>;
	nameLost?(app:GApplication):boolean|Promise<boolean>;
}
export interface GApplicationEnvironment {
	cwd:string;
	env:Readonly<Record<string,string>>;
	output:CommandLineOutput;
	// a dedicated session bus connection for this process
	bus:Bus|null;
}
// The packed main options (g_application_parse_command_line); supplied by
// gapplicationOptions.ts so this file stays the D-Bus half.
// What g_application_parse_command_line produced: text it printed (help,
// errors, --version) and either an exit status or the options and argv.
// It may set G_APPLICATION_IS_SERVICE or REPLACE in the returned flags.
export type ParseCommandLine=(app:GApplication,argv:string[])=>
	{stdout:string;stderr:string}&({exit:number}|{options:PlatformData;argv:string[];flags:number;applicationId:string|null});

export class GApplication {
	flags:number;
	version:string|null=null;
	inactivityTimeout=0;
	private useCount=0;
	private inactivityTimer:ReturnType<typeof setTimeout>|undefined;
	private wake:(()=>void)|undefined;
	private mustQuitNow=false;
	private busyCount=0;
	isRegistered=false;
	isRemote=false;
	private impl:GApplicationImpl|undefined;
	// GDBus dispatches method calls from the main loop, which g_application_run
	// enters only after register () has run ::startup. Calls that arrive
	// earlier (a D-Bus activation's held message) wait for this.
	private openMainLoop!:()=>void;
	readonly mainLoop=new Promise<void>(resolve=>{this.openMainLoop=resolve;});
	applicationId:string|null;
	readonly klass:GApplicationClass;
	readonly actions:GActionGroup;
	readonly environment:GApplicationEnvironment;
	readonly parseCommandLine:ParseCommandLine|undefined;
	constructor(applicationId:string|null,flags:number,klass:GApplicationClass,actions:GActionGroup|null,environment:GApplicationEnvironment,parseCommandLine?:ParseCommandLine){
		if(applicationId!==null&&!applicationIdIsValid(applicationId))throw Error('Invalid application id: '+applicationId);
		this.applicationId=applicationId;this.flags=flags;this.klass=klass;
		// priv->actions always exists in GLib: remotes sync against it
		this.actions=actions??new GSimpleActionGroup();this.environment=environment;this.parseCommandLine=parseCommandLine;
	}
	get dbusConnection():Bus|null{return this.impl?.bus??null;}
	get dbusObjectPath():string|null{return this.impl?.objectPath??null;}
	// get_platform_data
	getPlatformData(options?:PlatformData):PlatformData{
		const builder:PlatformData=[['cwd',{signature:'ay',value:bytestring(this.environment.cwd)}]];
		if(this.flags&G_APPLICATION_SEND_ENVIRONMENT)
			builder.push(['environ',{signature:'aay',value:Object.entries(this.environment.env).map(([k,v])=>bytestring(k+'='+v))}]);
		if(options)builder.push(['options',{signature:'a{sv}',value:options}]);
		this.klass.addPlatformData?.(this,builder);
		return builder;
	}
	beforeEmit(data:PlatformData):void{this.klass.beforeEmit?.(this,data);}
	afterEmit(data:PlatformData):void{this.klass.afterEmit?.(this,data);}
	async emitActivate():Promise<void>{
		if(this.klass.activate){await this.klass.activate(this);return;}
		// g_application_real_activate
		if(!(this.flags&G_APPLICATION_IS_SERVICE))console.warn('Your application does not implement g_application_activate() and has no handlers connected to the "activate" signal.  It should do one of these.');
	}
	async emitOpen(files:string[],hint:string):Promise<void>{
		if(this.klass.open){await this.klass.open(this,files,hint);return;}
		console.warn('Your application claims to support opening files but does not implement g_application_open() and has no handlers connected to the "open" signal.');
	}
	async emitCommandLine(cmdline:GApplicationCommandLine):Promise<number>{
		if(this.klass.commandLine)return await this.klass.commandLine(this,cmdline);
		// g_application_real_command_line
		console.warn('Your application claims to support custom command line handling but does not implement g_application_command_line() and has no handlers connected to the "command-line" signal.');
		return 1;
	}
	// g_application_register
	async register():Promise<void>{
		if(this.isRegistered)return;
		if(this.applicationId===null)this.flags|=G_APPLICATION_NON_UNIQUE;
		this.impl=await GApplicationImpl.register(this,this.applicationId,this.flags,this.actions);
		this.isRemote=this.impl.remote;
		this.isRegistered=true;
		try{if(!this.isRemote)await this.klass.startup?.(this);}
		finally{this.openMainLoop();}
	}
	// g_application_hold and g_application_release
	hold():void{
		if(this.inactivityTimer!==undefined){clearTimeout(this.inactivityTimer);this.inactivityTimer=undefined;}
		this.useCount++;
	}
	release():void{
		if(this.useCount<=0)throw Error('g_application_release: use count is zero');
		this.useCount--;
		if(this.useCount===0&&this.inactivityTimeout)this.armInactivity(this.inactivityTimeout);
		this.poke();
	}
	get holdCount():number{return this.useCount;}
	private armInactivity(ms:number):void{this.inactivityTimer=setTimeout(()=>{this.inactivityTimer=undefined;this.poke();},ms);}
	private poke():void{const wake=this.wake;this.wake=undefined;wake?.();}
	// g_application_quit
	quit():void{this.mustQuitNow=true;this.poke();}
	// g_application_mark_busy and g_application_unmark_busy
	markBusy():void{if(++this.busyCount===1)this.impl?.setBusyState(true);}
	unmarkBusy():void{if(this.busyCount<=0)throw Error('g_application_unmark_busy: not busy');if(--this.busyCount===0)this.impl?.setBusyState(false);}
	get isBusy():boolean{return this.busyCount>0;}
	// g_application_activate
	async activate():Promise<void>{
		if(!this.isRegistered)throw Error('g_application_activate: not registered');
		if(this.isRemote){await this.impl!.activate(this.getPlatformData());return;}
		const data=this.getPlatformData();
		this.beforeEmit(data);
		try{await this.emitActivate();}finally{this.afterEmit(data);}
	}
	// g_application_open
	async open(files:string[],hint:string):Promise<void>{
		if(!(this.flags&G_APPLICATION_HANDLES_OPEN))throw Error('g_application_open: application does not handle open');
		if(!this.isRegistered)throw Error('g_application_open: not registered');
		if(this.isRemote){await this.impl!.open(files,hint,this.getPlatformData());return;}
		const data=this.getPlatformData();
		this.beforeEmit(data);
		try{await this.emitOpen(files,hint);}finally{this.afterEmit(data);}
	}
	// g_application_call_command_line
	private async callCommandLine(argv:string[],options:PlatformData|null):Promise<number>{
		if(this.isRemote)return this.impl!.commandLine(argv,this.getPlatformData(options??undefined),this.environment.output);
		const data=this.getPlatformData(options??undefined);
		this.beforeEmit(data);
		try{
			const cmdline=new GApplicationCommandLine(argv.map(bytestring),options,data,this.environment.output);
			const status=await this.emitCommandLine(cmdline);
			cmdline.setExitStatus(status);
			return cmdline.getExitStatus();
		}finally{this.afterEmit(data);}
	}
	// g_application_real_local_command_line
	private async realLocalCommandLine(args:{argv:string[];status:number}):Promise<boolean>{
		const parsed=this.parseCommandLine?this.parseCommandLine(this,args.argv):{stdout:'',stderr:'',options:[] as PlatformData,argv:args.argv,flags:this.flags,applicationId:this.applicationId};
		if(parsed.stdout)await this.environment.output.stdout(parsed.stdout);
		if(parsed.stderr)await this.environment.output.stderr(parsed.stderr);
		if('exit' in parsed){args.status=parsed.exit;return true;}
		args.argv=parsed.argv;this.flags=parsed.flags;this.applicationId=parsed.applicationId;
		args.status=this.klass.handleLocalOptions?await this.klass.handleLocalOptions(this,parsed.options):-1;
		if(args.status>=0)return true;
		try{await this.register();}
		catch(error){if(error instanceof GProcessExit)throw error;await this.environment.output.stderr('Failed to register: '+gerrorMessage(error)+'\n');args.status=1;return true;}
		const nArgs=args.argv.length;
		if(this.flags&G_APPLICATION_IS_SERVICE){
			if(nArgs>1){await this.environment.output.stderr('GApplication service mode takes no arguments.\n');this.flags&=~G_APPLICATION_IS_SERVICE;args.status=1;}
			else args.status=0;
		}else if(this.flags&G_APPLICATION_HANDLES_COMMAND_LINE){
			args.status=await this.callCommandLine(args.argv,parsed.options);
		}else if(nArgs<=1){await this.activate();args.status=0;}
		else if(!(this.flags&G_APPLICATION_HANDLES_OPEN)){console.error('This application can not open files.');args.status=1;}
		else{
			const cmd=new GApplicationCommandLine([],null,this.getPlatformData());
			await this.open(args.argv.slice(1).map(arg=>cmd.createFileForArg(arg)),'');args.status=0;
		}
		return true;
	}
	// g_application_run: resolves with the exit status once the use count
	// and the inactivity timeout are both gone, or after quit()
	async run(argv:readonly string[]):Promise<number>{
		try{return await this.runMain(argv);}
		catch(error){if(error instanceof GProcessExit)return error.status;throw error;}
	}
	private async runMain(argv:readonly string[]):Promise<number>{
		const args={argv:[...argv],status:0};
		const handled=this.klass.localCommandLine?await this.klass.localCommandLine(this,args):await this.realLocalCommandLine(args);
		if(!handled){
			try{await this.register();}
			catch(error){if(error instanceof GProcessExit)throw error;await this.environment.output.stderr('Failed to register: '+gerrorMessage(error)+'\n');return 1;}
			args.status=await this.callCommandLine(args.argv,null);
		}
		if(this.flags&G_APPLICATION_IS_SERVICE&&this.isRegistered&&!this.useCount&&this.inactivityTimer===undefined)this.armInactivity(10000);
		while((this.useCount||this.inactivityTimer!==undefined)&&!this.mustQuitNow){
			await new Promise<void>(resolve=>{this.wake=resolve;});
			args.status=0;
		}
		if(this.isRegistered&&!this.isRemote)await this.klass.shutdown?.(this);
		if(this.impl){
			this.isRegistered=false;
			const impl=this.impl;this.impl=undefined;
			await impl.destroy();
		}
		return args.status;
	}
	// g_application_activate_action and g_application_change_action_state:
	// a remote forwards to the primary's org.gtk.Actions (GDBusActionGroup),
	// without waiting for its reply, as g_dbus_connection_call with no callback
	activateAction(name:string,parameter:GVariant|null):void|Promise<void>{
		if(this.isRemote){this.impl!.remoteAction('Activate',name,parameter===null?[]:[parameter],this.getPlatformData());return;}
		return this.actions.activateAction(name,parameter);
	}
	changeActionState(name:string,value:GVariant):void|Promise<void>{
		if(this.isRemote){this.impl!.remoteAction('SetState',name,value,this.getPlatformData());return;}
		return this.actions.changeActionState(name,value);
	}
	// name-lost default handler: g_application_real_name_lost quits
	async nameLost():Promise<void>{
		if(this.klass.nameLost&&await this.klass.nameLost(this))return;
		this.quit();
	}
}

// GApplicationImpl
export class GApplicationImpl {
	readonly objectPath:string;
	private unexports:Unsubscribe[]=[];
	private nameLostSignal:Unsubscribe|undefined;
	private primary=false;
	private registered=false;
	private busy=false;
	remote=false;
	readonly app:GApplication;
	readonly bus:Bus|null;
	readonly busName:string|null;
	private constructor(app:GApplication,bus:Bus|null,busName:string|null,appid:string|null){
		this.app=app;this.bus=bus;this.busName=busName;
		this.objectPath=applicationPathFromAppId(appid);
	}
	// g_application_impl_register
	static async register(app:GApplication,appid:string|null,flags:number,actions:GActionGroup|null):Promise<GApplicationImpl>{
		if(!(flags&G_APPLICATION_NON_UNIQUE)&&appid===null)throw Error('g_application_impl_register: unique application needs an id');
		const impl=new GApplicationImpl(app,app.environment.bus,flags&G_APPLICATION_NON_UNIQUE?null:appid,appid);
		// without a session bus, proceed as a normal non-unique application
		if(!impl.bus)return impl;
		if(!(flags&G_APPLICATION_IS_LAUNCHER)){
			try{await impl.attemptPrimary(actions);}
			catch(error){await impl.destroy();throw error;}
			if(impl.primary)return impl;
			await impl.stopPrimary();
			if(flags&G_APPLICATION_IS_SERVICE){
				await impl.destroy();
				throw new GDBusError('Failed',"Unable to acquire bus name '"+appid+"'");
			}
		}
		// g_dbus_action_group_sync: proves the primary exists
		try{await impl.bus.call(impl.busName!,impl.objectPath,'org.gtk.Actions','DescribeAll','',[]);}
		catch(error){await impl.destroy();throw error;}
		impl.remote=true;
		return impl;
	}
	// g_application_impl_attempt_primary
	private async attemptPrimary(actions:GActionGroup|null):Promise<void>{
		const app=this.app,raw=this.bus!;
		// objects registered here and in dbus_register answer from the main loop
		const bus:Bus=Object.create(raw,{exportObject:{value:(path:string,iface:string,handlers:Record<string,BusHandler>,options?:Parameters<Bus['exportObject']>[3])=>
			raw.exportObject(path,iface,Object.fromEntries(Object.entries(handlers).map(([name,handler])=>[name,async(args:unknown[],sender?:string)=>{await app.mainLoop;return handler(args,sender);}])),options)}});
		const before=(data:PlatformData)=>app.beforeEmit(data),after=(data:PlatformData)=>app.afterEmit(data);
		const activate=async([data]:unknown[])=>{
			const platformData=data as PlatformData;
			before(platformData);try{await app.emitActivate();}finally{after(platformData);}
			return [];
		};
		const open=async(uris:unknown,hint:string,data:unknown)=>{
			if(!(app.flags&G_APPLICATION_HANDLES_OPEN))throw new GDBusError('NotSupported','Application does not open files');
			const platformData=data as PlatformData;
			before(platformData);try{await app.emitOpen((uris as unknown[]).map(String),hint);}finally{after(platformData);}
			return [];
		};
		this.unexports.push(bus.exportObject(this.objectPath,'org.gtk.Application',{
			Activate:activate,
			Open:([uris,hint,data])=>open(uris,String(hint),data),
			CommandLine:async([path,argumentsValue,data],sender)=>{
				if(!(app.flags&G_APPLICATION_HANDLES_COMMAND_LINE))throw new GDBusError('NotSupported','Application does not handle command line arguments');
				const platformData=data as PlatformData;
				let reply!:(status:number)=>void;
				const replied=new Promise<number>(resolve=>{reply=resolve;});
				// the reply waits for done(), which the last reference drop
				// performs after the handler, as g_object_unref (cmdline) does
				const cmdline=new GDBusCommandLine(argumentsValue as unknown[],platformData,bus,String(sender??''),String(path),reply);
				before(platformData);
				try{
					const status=await app.emitCommandLine(cmdline);
					cmdline.setExitStatus(status);
				}finally{after(platformData);cmdline.done();}
				return [await replied];
			},
		},{methods:{
			Activate:{inSignature:'a{sv}',outSignature:''},Open:{inSignature:'assa{sv}',outSignature:''},
			CommandLine:{inSignature:'oaaya{sv}',outSignature:'i'},
		},introspectionXml:xml.application}));
		this.unexports.push(bus.exportObject(this.objectPath,'org.freedesktop.Application',{
			Activate:activate,
			Open:([uris,data])=>open(uris,'',data),
			ActivateAction:async([name,parameters,data])=>{
				const group=actions,query=group?.queryAction(String(name));
				if(!group||!query)throw new GDBusError('InvalidArgs','Unknown action \u2018'+name+'\u2019');
				const values=parameters as GVariant[];
				// several parameters are accepted as one tuple of exactly that many
				const parameter:GVariant|null=values.length>1
					?{signature:'('+values.map(v=>v.signature).join('')+')',value:values}
					:values[0]??null;
				if(!(query.parameterType===null&&parameter===null||query.parameterType!==null&&parameter!==null&&parameter.signature===query.parameterType))
					throw new GDBusError('InvalidArgs','Invalid parameter for action \u2018'+name+'\u2019: expected type '+(query.parameterType??'()')+' but got type '+(parameter?.signature??'()'));
				const platformData=data as PlatformData;
				before(platformData);try{await group.activateAction(String(name),parameter);}finally{after(platformData);}
				return [];
			},
		},{methods:{
			Activate:{inSignature:'a{sv}',outSignature:''},Open:{inSignature:'asa{sv}',outSignature:''},
			ActivateAction:{inSignature:'sava{sv}',outSignature:''},
		},introspectionXml:xml.freedesktop}));
		// g_application_impl_get_property: Busy is the only property
		this.unexports.push(bus.exportObject(this.objectPath,DBUS_INTERFACE_PROPERTIES,{
			Get:([iface,property])=>{
				if(iface!=='org.gtk.Application')throw new GDBusError('InvalidArgs',"No such interface \u201c"+iface+"\u201d");
				if(property!=='Busy')throw new GDBusError('InvalidArgs',"No such property \u201c"+property+"\u201d");
				return [{signature:'b',value:this.busy}];
			},
			GetAll:([iface])=>{
				if(iface==='org.gtk.Application')return [[['Busy',{signature:'b',value:this.busy}]]];
				if(iface==='org.freedesktop.Application')return [[]];
				throw new GDBusError('InvalidArgs',"No such interface \u201c"+iface+"\u201d");
			},
			Set:([iface,property])=>{
				if(iface!=='org.gtk.Application')throw new GDBusError('InvalidArgs',"No such interface \u201c"+iface+"\u201d");
				if(property!=='Busy')throw new GDBusError('InvalidArgs',"No such property \u201c"+property+"\u201d");
				throw new GDBusError('PropertyReadOnly',"Property \u201cBusy\u201d is not writable");
			},
		},{methods:{Get:{inSignature:'ss',outSignature:'v'},GetAll:{inSignature:'s',outSignature:'a{sv}'},Set:{inSignature:'ssv',outSignature:''}},introspectionXml:xml.properties}));
		if(actions)this.unexports.push(exportActionGroup(bus,this.objectPath,actions,before,after));
		this.registered=true;
		await app.klass.dbusRegister?.(app,bus,this.objectPath);
		// non-unique applications always act as primary instance
		if(this.busName===null){this.primary=true;return;}
		let ownerFlags=G_BUS_NAME_OWNER_FLAGS_DO_NOT_QUEUE;
		if(app.flags&G_APPLICATION_ALLOW_REPLACEMENT){
			this.nameLostSignal=bus.subscribe({sender:DBUS_SERVICE_DBUS,path:DBUS_PATH_DBUS,interfaceName:DBUS_INTERFACE_DBUS,member:'NameLost'},signal=>{
				if(signal.args[0]!==this.busName)return;
				this.primary=false;
				void this.stopPrimary().then(()=>app.nameLost());
			});
			ownerFlags|=G_BUS_NAME_OWNER_FLAGS_ALLOW_REPLACEMENT;
		}
		if(app.flags&G_APPLICATION_REPLACE)ownerFlags|=G_BUS_NAME_OWNER_FLAGS_REPLACE;
		const [rval]=await bus.call(DBUS_SERVICE_DBUS,DBUS_PATH_DBUS,DBUS_INTERFACE_DBUS,'RequestName','su',[this.busName,ownerFlags]);
		this.primary=rval!==DBUS_REQUEST_NAME_REPLY_EXISTS;
		if(!this.primary&&this.nameLostSignal){this.nameLostSignal();this.nameLostSignal=undefined;}
	}
	// g_application_impl_stop_primary, safe to call more than once
	async stopPrimary():Promise<void>{
		const bus=this.bus;if(!bus)return;
		if(this.registered){this.registered=false;await this.app.klass.dbusUnregister?.(this.app,bus,this.objectPath);}
		for(const unexport of this.unexports.splice(0).reverse())unexport();
		if(this.nameLostSignal){this.nameLostSignal();this.nameLostSignal=undefined;}
		if(this.primary&&this.busName){
			this.primary=false;
			await bus.call(DBUS_SERVICE_DBUS,DBUS_PATH_DBUS,DBUS_INTERFACE_DBUS,'ReleaseName','s',[this.busName]).catch(()=>{});
		}
	}
	// g_application_impl_set_busy_state
	setBusyState(busy:boolean):void{
		if(this.busy===busy)return;
		this.busy=busy;
		this.bus?.emitSignal(this.objectPath,DBUS_INTERFACE_PROPERTIES,'PropertiesChanged','sa{sv}as',['org.gtk.Application',[['Busy',{signature:'b',value:busy}]],[]]);
	}
	async destroy():Promise<void>{await this.stopPrimary();}
	// g_application_impl_activate and g_application_impl_open: no reply wanted
	async activate(platformData:PlatformData):Promise<void>{
		await this.bus!.call(this.busName!,this.objectPath,'org.gtk.Application','Activate','a{sv}',[platformData]);
	}
	async open(uris:string[],hint:string,platformData:PlatformData):Promise<void>{
		await this.bus!.call(this.busName!,this.objectPath,'org.gtk.Application','Open','assa{sv}',[uris,hint,platformData]);
	}
	remoteAction(member:'Activate'|'SetState',name:string,value:GVariant[]|GVariant,platformData:PlatformData):void{
		void this.bus!.call(this.busName!,this.objectPath,'org.gtk.Actions',member,member==='Activate'?'sava{sv}':'sva{sv}',[name,value,platformData]).catch(()=>{});
	}
	// g_application_impl_command_line
	async commandLine(argv:string[],platformData:PlatformData,output:CommandLineOutput):Promise<number>{
		const bus=this.bus!;
		const unexport=bus.exportObject(COMMAND_LINE_PATH,'org.gtk.private.CommandLine',{
			Print:async([message])=>{await output.stdout(String(message));return [];},
			PrintError:async([message])=>{await output.stderr(String(message));return [];},
		},{methods:{Print:{inSignature:'s',outSignature:''},PrintError:{inSignature:'s',outSignature:''}},introspectionXml:xml.commandLine});
		try{
			const [status]=await bus.call(this.busName!,this.objectPath,'org.gtk.Application','CommandLine','oaaya{sv}',[COMMAND_LINE_PATH,argv.map(bytestring),platformData]);
			return Number(status);
		}catch(error){
			await output.stderr(gerrorMessage(error)+'\n');
			return 1;
		}finally{unexport();}
	}
}
