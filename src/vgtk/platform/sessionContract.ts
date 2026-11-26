import type {NativeCliInit} from './cliWire';
import type {NativePortMetadata, NativePortId} from './nativePorts';
import type {RootScreenshot} from '../../dom/broadwayRootBacking';
import type {GuestPtyService,FileInfo} from './types';
// Actual session bridge (created by vibeos-session.mjs after its kernel exists).
export interface SessionBridge {
	env: Readonly<Record<string,string>>;
	rootfs:unknown;
	files:unknown;
	kernel:unknown;
	home:string;
	pty?:GuestPtyService;
	captureRootWindow?():RootScreenshot|undefined|Promise<RootScreenshot|undefined>;
	connectDBus():Promise<MessagePort>;
	spawn(argv:string[],options?:{cwd?:string;env?:Record<string,string>}):{pid:number};
	kill(pid:number,signal:number):number;
	installEnvironment(env:{SESSION_MANAGER:string;ICEAUTHORITY:string}):void;
	removeEnvironment():void;
}
export interface SessionPortHost {
	metadata: NativePortMetadata[];
	initialize(bridge:SessionBridge):Promise<void>;
	startService(id:NativePortId):Promise<boolean>;
	startBoot():Promise<void>;
	launch(argv:string[],environment?:Record<string,string>):Promise<boolean>;
	replaces(argv0:string):boolean;
	route(argv:readonly string[]):'cli'|'gui'|'wasm';
	startCli(init:NativeCliInit,port:MessagePort):Promise<void>;
	dispose():Promise<void>;
}
export type SessionPortFactory = (search:string,base:string)=>Promise<SessionPortHost>;
export type GuestStat = FileInfo & {mode?:number;type?:string};
