// vibeOS native CLI adapter. The fastfetch 2.71.0 implementation is in
// fastfetch.ts and the upstream-shaped modules beneath it. Kernel owns
// PID, parent, descriptors, process lifetime and child execution.
import type { NativePortDescriptor, PlatformServices, NativeCliInvocation, NativeCliResult } from '../../vgtk/platform';
import type { Guest, GuestStatvfs, Uname } from './guest';
import { ffRun } from './fastfetch';

// Requested in .handoff/vgtk-api-requests.md. The implementation belongs
// to port-vgtk and native-port-plan. Keep this optional until it exists;
// no fabricated statvfs, host navigator, or second process allocator.
export interface FastfetchGuestSystem {
	uname(): Promise<Uname>;
	pageSize(): Promise<number>;
	credentials(): Promise<{uid:number;euid:number;gid:number;egid:number}>;
	statvfs(path:string): Promise<GuestStatvfs>;
	execCapture(argv:readonly string[],options:{cwd:string;env:Readonly<Record<string,string>>;signal?:AbortSignal}): Promise<{code:number;stdout:Uint8Array;stderr:Uint8Array}>;
}
type FastfetchPlatformServices = PlatformServices & {
	guestSystem?(pid:number):Promise<FastfetchGuestSystem>;
};
const decoder=new TextDecoder();
const encoder=new TextEncoder();
function unavailable(error:unknown):boolean {
	if(typeof error!=='object'||error===null)return false;
	const e=error as {code?:string;errno?:number};
	return e.code==='ENOENT'||e.code==='ENOTDIR'||e.errno===44||e.errno===54;
}
async function optional<T>(work:()=>Promise<T>):Promise<T|undefined> {
	try{return await work();}catch(error){if(unavailable(error))return undefined;throw error;}
}
const trailingSlash=(path:string)=>path.endsWith('/')?path:path+'/';
function absolutePath(cwd:string,path:string):string {
	const parts=(path.startsWith('/')?path:cwd+'/'+path).split('/');
	const normalized:string[]=[];
	for(const part of parts){if(part==='..')normalized.pop();else if(part&&part!=='.')normalized.push(part);}
	return '/'+normalized.join('/');
}
export async function guestForInvocation(io:NativeCliInvocation,services:FastfetchPlatformServices):Promise<Guest> {
	if(!services.guestSystem)throw Error('fastfetch: PID-bound guestSystem service is not installed');
	if(!services.fs.readlink)throw Error('fastfetch: PID-bound guest readlink service is not installed');
	const system=await services.guestSystem(io.pid);
	const fs=services.fs;
	const path=(value:string)=>absolutePath(io.cwd,value);
	const readText=(value:string)=>optional(async()=>decoder.decode(await fs.readFile(path(value))));
	const readLink=(value:string)=>optional(()=>fs.readlink!(path(value)));
	const [credentials,pageSize,passwd,stat,exePath]=await Promise.all([
		system.credentials(),system.pageSize(),readText('/etc/passwd'),
		readText('/proc/'+io.pid+'/stat'),readLink('/proc/'+io.pid+'/exe'),
	]);
	const match=/^\d+ \(([\s\S]*)\) \S+ (\d+) /.exec(stat??'');
	if(!match)throw Error('fastfetch: actual invocation is absent from procfs');
	if(!exePath)throw Error('fastfetch: actual invocation exe is absent from procfs');
	const pw=passwd?.split('\n').map(line=>line.split(':')).find(line=>line.length>=7&&Number(line[2])===credentials.uid);
	if(!pw)throw Error('fastfetch: actual guest UID has no passwd entry');
	if(!Number.isSafeInteger(pageSize)||pageSize<=0)throw Error('fastfetch: invalid guest page size');
	const size=io.terminalSize(1);
	return {
		env:io.env,
		identity:{uid:credentials.uid,userName:pw[0],fullUserName:pw[4],homeDir:trailingSlash(pw[5]),userShell:pw[6],exePath,pid:io.pid,ppid:Number(match[2]),cwd:trailingSlash(io.cwd)},
		isTTY:io.isatty(1),cols:size?.columns??0,pageSize,
		uname:()=>system.uname(),readText,readLink,
		readDir:value=>optional(()=>fs.readDir(path(value))),
		statvfs:value=>optional(()=>system.statvfs(path(value))),
		async xfconf(channel,property){
			const value=await services.xfconf.channel(channel).getProperty(property);
			return typeof value==='string'||typeof value==='number'||typeof value==='boolean'?value:undefined;
		},
		async run(argv){
			const result=await system.execCapture(argv,{cwd:io.cwd,env:io.env,signal:io.signal});
			return {code:result.code,stdout:decoder.decode(result.stdout),stderr:decoder.decode(result.stderr)};
		},
		// Emscripten CLOCK_REALTIME uses Date.now; the libc default local
		// timezone is the browser's offset. An explicit TZ override will
		// need a guest libc timezone provider when implemented.
		now:()=>Date.now(),timezoneOffset:epoch=>-new Date(epoch).getTimezoneOffset(),
	};
}
export async function runFastfetchCli(io:NativeCliInvocation,services:FastfetchPlatformServices):Promise<NativeCliResult> {
	io.signal.throwIfAborted();
	const guest=await guestForInvocation(io,services);
	const result=await ffRun(io.argv.slice(1),guest);
	io.signal.throwIfAborted();
	if(result.stdout)await io.stdout(encoder.encode(result.stdout));
	if(result.stderr)await io.stderr(encoder.encode(result.stderr));
	return {code:result.code};
}
export const port:NativePortDescriptor={
	id:'fastfetch',replaces:['fastfetch'],busNames:[],startup:'on-demand',
	cli:{names:['fastfetch'],run:runFastfetchCli},
	start(){throw Error('fastfetch requires a kernel CLI invocation');},
};
export default port;
