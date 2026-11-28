// xfce4-terminal 1.2.0 bcc92696 terminal/terminal-gdbus.c and
// terminal-config.h.in: the org.xfce.Terminal5 service. Each process owns
// its own session bus connection (NativePortHost.connectDBus), as the C
// program does with g_bus_get_sync / g_bus_own_name.
// Copyright (c) 2004-2007 os-cillation e.K., Benedikt Meurer.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// GDBus behavior carried over: ^ay / ^aay bytestrings keep their trailing
// NUL, an unregistered GError domain travels as
// org.gtk.GDBus.UnmappedGError.Quark._<quark>.Code<n> and comes back as
// "GDBus.Error:<name>: <message>" (g_dbus_error_new_for_dbus_error), the
// Launch call uses G_DBUS_CALL_FLAGS_NO_AUTO_START and a 2000 ms timeout,
// and g_bus_own_name uses G_BUS_NAME_OWNER_FLAGS_NONE (RequestName flags 0).
import type {DBusMessage,DBusPeer} from '../../vgtk/platform/nativePorts';

export const TERMINAL_DBUS_METHOD_LAUNCH='Launch';
export const TERMINAL_DBUS_INTERFACE='org.xfce.Terminal5';
export const TERMINAL_DBUS_SERVICE='org.xfce.Terminal5';
export const TERMINAL_DBUS_PATH='/org/xfce/Terminal';
// terminal_error_quark and TerminalError (terminal-app.h)
export const TERMINAL_ERROR='terminal-error-quark';
export const TerminalErrorCode={LinkerFailure:0,UserMismatch:1,DisplayMismatch:2,Options:3,Failed:4} as const;

const introspectionXml="<node><interface name='"+TERMINAL_DBUS_INTERFACE+"'><method name='"+TERMINAL_DBUS_METHOD_LAUNCH+"'>"+
	"<arg type='u' name='uid' direction='in'/><arg type='ay' name='display-name' direction='in'/><arg type='aay' name='argv' direction='in'/>"+
	'</method></interface></node>';

// a GError as the caller of g_dbus_connection_call_sync sees it
export class TerminalGError extends Error {
	readonly domain:string;readonly code:number;
	constructor(domain:string,code:number,message:string){super(message);this.domain=domain;this.code=code;}
	matches(domain:string,code:number):boolean{return this.domain===domain&&this.code===code;}
}

// _g_dbus_error_encode_gerror for a domain GDBus has no mapping for
export function unmappedErrorName(domain:string,code:number):string {
	let name='org.gtk.GDBus.UnmappedGError.Quark._';
	for(const byte of new TextEncoder().encode(domain))name+=/[0-9A-Za-z]/.test(String.fromCharCode(byte))?String.fromCharCode(byte):'_'+byte.toString(16).padStart(2,'0');
	return name+'.Code'+code;
}
// g_dbus_error_new_for_dbus_error: decodes an unmapped GError name back
// into its domain and code; anything else is G_IO_ERROR_DBUS_ERROR (36)
export function errorFromDBus(name:string,message:string):TerminalGError {
	const text='GDBus.Error:'+name+': '+message;
	const m=/^org\.gtk\.GDBus\.UnmappedGError\.Quark\._((?:[0-9A-Za-z]|_[0-9a-f]{2})+)\.Code(\d+)$/.exec(name);
	if(m){
		const bytes:number[]=[];
		for(let i=0;i<m[1].length;){
			if(m[1][i]==='_'){bytes.push(parseInt(m[1].slice(i+1,i+3),16));i+=3;}
			else bytes.push(m[1].charCodeAt(i++));
		}
		return new TerminalGError(new TextDecoder().decode(Uint8Array.from(bytes)),Number(m[2]),text);
	}
	return new TerminalGError('g-io-error-quark',36,text);
}

// g_variant_new ("^ay", s) keeps the NUL terminator
export function toBytestring(s:string):Uint8Array {
	const bytes=new TextEncoder().encode(s),out=new Uint8Array(bytes.length+1);
	out.set(bytes);return out;
}
// g_variant_get_bytestring: the data up to its first NUL, or "" when the
// array is not NUL terminated
export function fromBytestring(value:unknown):string {
	const bytes=value instanceof Uint8Array?value:Uint8Array.from(Array.isArray(value)?value as number[]:[]);
	if(!bytes.length||bytes[bytes.length-1]!==0)return '';
	const end=bytes.indexOf(0);
	return new TextDecoder().decode(bytes.subarray(0,end));
}

// terminal_gdbus_display_name: $DISPLAY without its screen number
export function terminalGdbusDisplayName(env:Readonly<Record<string,string>>):string {
	const name=env.DISPLAY??'';
	const period=name.lastIndexOf('.');
	return period<0?name:name.slice(0,period);
}

export interface TerminalGdbusApp {
	// terminal_app_process; throws the GError message on option errors
	process(argv:string[]):Promise<void>;
}
export interface TerminalGdbusService {release():Promise<void>}

// terminal_gdbus_method_call
export async function terminalGdbusMethodCall(app:TerminalGdbusApp,uid:number,env:Readonly<Record<string,string>>,member:string,parameters:unknown[]):Promise<void> {
	if(member!==TERMINAL_DBUS_METHOD_LAUNCH)throw new TerminalGError('g-dbus-error-quark',19,'Unknown method for DBus service '+TERMINAL_DBUS_SERVICE);
	const [callerUid,displayName,argv]=parameters as [number,unknown,unknown[]];
	const displayName2=terminalGdbusDisplayName(env);
	if(callerUid!==uid)throw new TerminalGError(TERMINAL_ERROR,TerminalErrorCode.UserMismatch,'User id mismatch');
	if(fromBytestring(displayName)!==displayName2)throw new TerminalGError(TERMINAL_ERROR,TerminalErrorCode.DisplayMismatch,'Display mismatch');
	try{await app.process((argv??[]).map(fromBytestring));}
	catch(error){throw new TerminalGError(TERMINAL_ERROR,TerminalErrorCode.Options,error instanceof Error?error.message:String(error));}
}

const field=(message:DBusMessage,code:number)=>String(message.fields.get(code)?.value??'');
// terminal_gdbus_bus_acquired and terminal_gdbus_register_service. The
// object is registered on the connection first, then the name is
// requested; a queued request (name taken) is not an error, as
// g_bus_own_name returns a nonzero owner id either way.
export async function terminalGdbusRegisterService(app:TerminalGdbusApp,peer:DBusPeer,readBody:(message:DBusMessage)=>unknown[],uid:number,env:Readonly<Record<string,string>>):Promise<TerminalGdbusService> {
	const unsubscribe=peer.onMessage(message=>{
		if(message.type!==1||field(message,1)!==TERMINAL_DBUS_PATH)return;
		const iface=field(message,2),member=field(message,3),noReply=(message.flags&1)!==0;
		const reply=(signature='',values:unknown[]=[],error?:string)=>{if(!noReply)peer.reply(message,signature,values,error);};
		if(iface==='org.freedesktop.DBus.Introspectable'&&member==='Introspect'){reply('s',[introspectionXml]);return;}
		if(iface==='org.freedesktop.DBus.Peer'&&member==='Ping'){reply();return;}
		if(iface!==TERMINAL_DBUS_INTERFACE||member!==TERMINAL_DBUS_METHOD_LAUNCH){
			reply('s',['No such method \u201c'+member+'\u201d'],'org.freedesktop.DBus.Error.UnknownMethod');return;
		}
		if(field(message,8)!=='uayaay'){reply('s',['Type of message, \u201c('+field(message,8)+')\u201d, does not match expected type \u201c(uayaay)\u201d'],'org.freedesktop.DBus.Error.InvalidArgs');return;}
		void terminalGdbusMethodCall(app,uid,env,member,readBody(message)).then(()=>reply(),error=>{
			const e=error instanceof TerminalGError?error:new TerminalGError(TERMINAL_ERROR,TerminalErrorCode.Failed,String(error));
			reply('s',[e.message],e.domain===TERMINAL_ERROR?unmappedErrorName(e.domain,e.code):'org.freedesktop.DBus.Error.UnknownMethod');
		});
	});
	try{await peer.busCall('RequestName','su',[TERMINAL_DBUS_SERVICE,0]);}
	catch(error){unsubscribe();throw error;}
	return {
		async release(){
			unsubscribe();
			await peer.busCall('ReleaseName','s',[TERMINAL_DBUS_SERVICE]).catch(()=>undefined);
		},
	};
}

// terminal_gdbus_invoke_launch: resolves when the running service took the
// arguments, throws the TerminalGError the caller sees otherwise
export async function terminalGdbusInvokeLaunch(connect:()=>Promise<DBusPeer>,argv:readonly string[],uid:number,env:Readonly<Record<string,string>>):Promise<void> {
	let peer:DBusPeer;
	try{peer=await connect();}
	catch(error){throw new TerminalGError('g-io-error-quark',0,error instanceof Error?error.message:String(error));}
	let timer:ReturnType<typeof setTimeout>|undefined;
	try{
		const call=peer.call({destination:TERMINAL_DBUS_SERVICE,path:TERMINAL_DBUS_PATH,interface:TERMINAL_DBUS_INTERFACE,member:TERMINAL_DBUS_METHOD_LAUNCH,
			signature:'uayaay',values:[uid,toBytestring(terminalGdbusDisplayName(env)),argv.map(toBytestring)],flags:2});
		const timeout=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new TerminalGError('g-io-error-quark',24,'Timeout was reached')),2000);});
		await Promise.race([call,timeout]);
	}catch(error){
		if(error instanceof TerminalGError)throw error;
		const e=error as {name?:string;message?:string};
		if(e&&typeof e.name==='string'&&e.name.includes('.'))throw errorFromDBus(e.name,String(e.message??''));
		throw new TerminalGError('g-io-error-quark',0,String(e?.message??error));
	}finally{
		clearTimeout(timer);
		peer.close();
	}
}
