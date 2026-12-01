// vibeOS native CLI adapter. The fastfetch 2.71.0 implementation is in
// fastfetch.ts and the upstream-shaped modules beneath it. Kernel owns
// PID, parent, descriptors, process lifetime and child execution.
import type { NativePortDescriptor, PlatformServices, NativeCliInvocation, NativeCliResult } from '../../vgtk/platform';
import type { Guest, GuestStatvfs } from './guest';
import { ffRun } from './fastfetch';

// FS.statfsNode's placeholders (Emscripten src/lib/libfs.js) for a node the
// session kernel has no figure for: fastfetch.wasm prints these. files and
// ffree are FS.nextInode of that wasm process, which no other process can
// know, so they stay 0 here.
const EMSCRIPTEN_STATFS:GuestStatvfs={bsize:4096,frsize:4096,blocks:1000000,bfree:500000,bavail:500000,files:0,ffree:0,flags:2};
const decoder=new TextDecoder();
const encoder=new TextEncoder();
// A missing file is an open () that fails, not a failed process. The home
// and /tmp of the vibeOS kernel (Dusk) throw a plain Error whose message
// starts with the errno name and carries no code.
function unavailable(error:unknown):boolean {
	if(typeof error!=='object'||error===null)return false;
	const e=error as {code?:string;errno?:number;message?:unknown};
	return e.code==='ENOENT'||e.code==='ENOTDIR'||e.errno===44||e.errno===54||(typeof e.message==='string'&&/^(ENOENT|ENOTDIR)\b/.test(e.message));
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
export async function guestForInvocation(io:NativeCliInvocation,services:PlatformServices):Promise<Guest> {
	// PlatformServices.system exists only in the scope of a kernel process
	const system=services.system;
	if(!system)throw Error('fastfetch: the session kernel system service is not installed for this process');
	if(!services.fs.readlink)throw Error('fastfetch: PID-bound guest readlink service is not installed');
	const fs=services.fs;
	const path=(value:string)=>absolutePath(io.cwd,value);
	const readText=(value:string)=>optional(async()=>decoder.decode(await fs.readFile(path(value))));
	const readLink=(value:string)=>optional(()=>fs.readlink!(path(value)));
	const [status,passwd,stat,exePath]=await Promise.all([
		readText('/proc/'+io.pid+'/status'),readText('/etc/passwd'),
		readText('/proc/'+io.pid+'/stat'),readLink('/proc/'+io.pid+'/exe'),
	]);
	const match=/^\d+ \(([\s\S]*)\) \S+ (\d+) /.exec(stat??'');
	if(!match)throw Error('fastfetch: actual invocation is absent from procfs');
	if(!exePath)throw Error('fastfetch: actual invocation exe is absent from procfs');
	// getuid () of a session program (vibeos-user.c); the kernel states it
	// in /proc/PID/status
	const uid=/^Uid:\s+(\d+)/m.exec(status??'');
	if(!uid)throw Error('fastfetch: actual invocation has no Uid in procfs');
	const pw=passwd?.split('\n').map(line=>line.split(':')).find(line=>line.length>=7&&Number(line[2])===Number(uid[1]));
	if(!pw)throw Error('fastfetch: actual guest UID has no passwd entry');
	const pageSize=system.pageSize;
	if(!Number.isSafeInteger(pageSize)||pageSize<=0)throw Error('fastfetch: invalid guest page size');
	const size=io.terminalSize(1);
	return {
		env:io.env,
		identity:{uid:Number(uid[1]),userName:pw[0],fullUserName:pw[4],homeDir:trailingSlash(pw[5]),userShell:pw[6],exePath,pid:io.pid,ppid:Number(match[2]),cwd:trailingSlash(io.cwd)},
		isTTY:io.isatty(1),cols:size?.columns??0,pageSize,
		uname:()=>system.uname(),readText,readLink,
		readDir:value=>optional(()=>fs.readDir(path(value))),
		statvfs:async value=>{
			const answer=await optional(()=>system.statvfs(path(value)));
			if(answer===undefined)return undefined;
			return answer??{...EMSCRIPTEN_STATFS};
		},
		async xfconf(channel,property){
			const value=await services.xfconf.channel(channel).getProperty(property);
			return typeof value==='string'||typeof value==='number'||typeof value==='boolean'?value:undefined;
		},
		// posix_spawnp () and waitpid () of the wasm program: a child of this
		// process through the kernel, its exit status from the wait status
		async run(argv){
			const result=await services.launcher.spawnCapture([...argv],{cwd:io.cwd,env:{...io.env},signal:io.signal});
			return {code:(result.status>>8)&255,stdout:decoder.decode(result.stdout),stderr:decoder.decode(result.stderr)};
		},
		// Emscripten CLOCK_REALTIME uses Date.now; the libc default local
		// timezone is the browser's offset. An explicit TZ override will
		// need a guest libc timezone provider when implemented.
		now:()=>Date.now(),timezoneOffset:epoch=>-new Date(epoch).getTimezoneOffset(),
	};
}
export async function runFastfetchCli(io:NativeCliInvocation,services:PlatformServices):Promise<NativeCliResult> {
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
