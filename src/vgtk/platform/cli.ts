// Native CLI invocations are owned by the guest kernel, not GUI service handles.
import type { PlatformServices } from './index';
import type { NativeCloseGeometry, NativeViewOptions } from './nativePorts';
import type { Bus } from './types';
import type { CloneValue, ProgramMessage } from '../shell';
export interface NativeCliInvocation {
	readonly pid:number;
	readonly ppid?:number;
	readonly pgid?:number;
	readonly sid?:number;
	// Optional for existing descriptors/fixtures; the v1 kernel wire
	// always supplies these operations. No synthetic fd operations.
	read?(fd:number,max:number,nonblock?:boolean):Promise<Uint8Array>;
	write?(fd:number,bytes:Uint8Array):Promise<number>;
	ioctl?(fd:number,request:number,arg:number,bytes?:Uint8Array):Promise<{value:number;bytes?:Uint8Array}>;
	closeFd?(fd:number):Promise<void>;
	setSignalDisposition?(signal:number,disposition:'default'|'ignore'|'catch'):Promise<void>;
	readonly argv:readonly string[];
	readonly cwd:string;
	readonly env:Readonly<Record<string,string>>;
	readonly stdin:AsyncIterable<Uint8Array>;
	stdout(bytes:Uint8Array):Promise<void>;
	stderr(bytes:Uint8Array):Promise<void>;
	isatty(fd:number):boolean;
	terminalSize(fd:number):{rows:number;columns:number}|undefined;
	readonly signal:AbortSignal;
	onSignal(handler:(signal:number)=>void):()=>void;
}
export type NativeCliResult={code:number}|{signal:number};
// A CLI view belongs to its already-allocated kernel process. The descriptor
// owns its command completion (including signal handling); user close notifies
// it once, while explicit close, abort and exit only tear down the view.
export interface NativeCliViewHost {
	open(options:NativeViewOptions,receive:(message:ProgramMessage)=>void|Promise<void>,onClose:(geometry?:NativeCloseGeometry)=>void|Promise<void>):Promise<void>;
	send(type:string,payload?:CloneValue):void;
	close():Promise<void>;
	// A GtkApplication process maps any number of toplevels for its own
	// PID. Each closes on its own; the invocation's end closes the rest.
	// A declared modal reply/directory message may enter while its action
	// awaits the answer, including during a WM close request.
	openWindow?(options:NativeViewOptions,receive:(message:ProgramMessage)=>void|Promise<void>,onClose:(geometry?:NativeCloseGeometry)=>void|Promise<void>,modalMessages?:readonly string[]):Promise<NativeCliWindow>;
}
export interface NativeCliWindow {
	readonly id:string;
	send(type:string,payload?:CloneValue):void;
	setTitle(title:string):Promise<void>;
	setIcon?(icon:string):Promise<void>;
	close():Promise<void>;
}
// Per-invocation resources a process gets from the kernel host: its own
// session bus connection, as a GLib process opens one per g_bus_get.
export interface NativeCliProcess {
	connectBus():Promise<Bus&{dispose():void}>;
}
export interface NativeCliDescriptor {
	readonly names:readonly string[];
	// Synchronous, pure predicate evaluated before kernel allocation.
	matches?(argv:readonly string[]):boolean;
	run(io:NativeCliInvocation,services:PlatformServices,view?:NativeCliViewHost,process?:NativeCliProcess):Promise<NativeCliResult>;
}
export function validateCliResult(result:NativeCliResult):NativeCliResult{
	if('code' in result&&!('signal' in result)&&Number.isInteger(result.code)&&result.code>=0&&result.code<=255)return {code:result.code};
	if('signal' in result&&!('code' in result)&&Number.isInteger(result.signal)&&result.signal>0&&result.signal<=64)return {signal:result.signal};
	throw Error('Invalid native CLI wait status');
}
