// Adapters to the single caller-scoped native-port-plan provider.
import type { CommandContext } from './registry';
import { guestPath } from './input';
import { guestUserCount } from './login';
import { canonicalize_file_name, errno } from './coreutils/canonicalize';
import type { DfIO, FsUsage, MountEntry } from './coreutils/df';
import type { FreeIO } from './procps/free';
import type { UptimeIO } from './procps/uptime';
import type { ProcessorCounts } from './coreutils/nproc-lib';

export async function procText(ctx:CommandContext,path:string,fields:readonly string[]):Promise<string>{
 for(const field of fields)if(await ctx.kernelCall('vibe.proc.available',{path,field})!==true)
  throw Object.assign(Error(path+': '+field+' unavailable'),{code:'ENOSYS'});
 const data=await ctx.kernelCall('vibe.proc.read',{path,op:'read'});
 if(!Array.isArray(data)||!data.every(n=>Number.isInteger(n)&&n>=0&&n<=255))throw errno('EIO');
 return new TextDecoder().decode(Uint8Array.from(data));
}
const count=(n:unknown):bigint|null=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0?BigInt(n):null;
export function statfsUsage(value:unknown):FsUsage {
 if(!value||typeof value!=='object')throw errno('EIO');
 const s=value as Record<string,unknown>;
 return {blocksize:1n,blocks:count(s.totalBytes),bfree:count(s.freeBytes),bavail:count(s.availableBytes),files:count(s.files),ffree:count(s.ffree)};
}
const unescape=(s:string)=>s.replace(/\\([0-7]{3})/g,(_,n)=>String.fromCharCode(parseInt(n,8)));
const dummy=new Set(['autofs','proc','subfs','debugfs','devpts','fusectl','fuse.portal','mqueue','rpc_pipefs','sysfs','devfs','kernfs','ignore','none','cgroup','cgroup2','bpf','securityfs','pstore','tracefs','configfs','efivarfs']);
export async function dfIO(ctx:CommandContext):Promise<DfIO>{
 const stat=async(path:string)=>{const s=await ctx.vfs.stat(guestPath(ctx,path),ctx.caller);return {dev:BigInt(s.dev),mode:s.mode};};
 return {
  stat,
  async mounts(){
   const text=await ctx.fs.readFile('/proc/self/mounts',ctx.caller),out:MountEntry[]=[];
   for(const line of text.split('\n')){
    if(!line.trim())continue;
    const [source,target,type]=line.split(/\s+/).map(unescape);
    if(!source||!target||!type)throw errno('EIO');
    // Do not synthesize a device number for inaccessible mounts.
    let dev:bigint|null=null;try{dev=(await stat(target)).dev;}catch{/* inaccessible mount has no device number */}
    out.push({source,target,type,dev,dummy:dummy.has(type),remote:source.includes(':')||source.startsWith('//')});
   }
   return out;
  },
  statfs:async path=>statfsUsage(await ctx.kernelCall('vibe.fs.statfs',{path:guestPath(ctx,path)})),
  realpath:path=>canonicalize_file_name({cwd:ctx.cwd,stat:p=>ctx.vfs.stat(p,ctx.caller),readlink:p=>ctx.vfs.readlink(p,ctx.caller)},path),
  sync:async()=>{throw Object.assign(Error('sync provider unavailable'),{code:'ENOSYS'});},
 };
}
const memFields=['MemTotal','MemFree','MemAvailable','Cached','SReclaimable','Shmem','Buffers','SwapTotal','SwapFree'];
export const freeIO=(ctx:CommandContext):FreeIO=>({
 async meminfo(extra=[]){
  const fields=[...memFields,...extra],text=await procText(ctx,'/proc/meminfo',fields);
  const present=new Set(text.split('\n').filter(line=>/^[^:]+:\s*\d+(?:\s+kB)?\s*$/.test(line)).map(line=>line.split(':')[0]));
  if(fields.some(field=>!present.has(field)))throw errno('EIO');
  return text;
 },
 write:ctx.write,
 sleep:us=>new Promise<void>((resolve,reject)=>{
  if(ctx.signal.aborted){reject(Error('Process exited'));return;}
  const abort=()=>{clearTimeout(timer);reject(Error('Process exited'));};
  const timer=setTimeout(()=>{ctx.signal.removeEventListener('abort',abort);resolve();},us/1000);
  ctx.signal.addEventListener('abort',abort,{once:true});
 }),
});
export const uptimeIO=(ctx:CommandContext):UptimeIO=>({
 uptime:()=>procText(ctx,'/proc/uptime',['uptime']),
 users:()=>guestUserCount(ctx),
 async loadavg(){
  const s=await procText(ctx,'/proc/loadavg',['load1','load5','load15']);
  const a=s.trim().split(/\s+/).slice(0,3).map(Number);
  if(a.length!==3||!a.every(n=>Number.isFinite(n)&&n>=0))throw errno('EIO');
  return [a[0],a[1],a[2]];
 },
 now:()=>Date.now()/1000,
 localtime:seconds=>{const d=new Date(seconds*1000),utc=ctx.env.TZ==='UTC'||ctx.env.TZ==='UTC0';return utc?{year:d.getUTCFullYear(),month:d.getUTCMonth()+1,day:d.getUTCDate(),hour:d.getUTCHours(),minute:d.getUTCMinutes(),second:d.getUTCSeconds()}:{year:d.getFullYear(),month:d.getMonth()+1,day:d.getDate(),hour:d.getHours(),minute:d.getMinutes(),second:d.getSeconds()};},
});
export function cpuListCount(text:string):number{
 const ranges=text.trim().split(',').map(s=>{
  const m=/^(\d+)(?:-(\d+))?$/.exec(s);if(!m)throw errno('EIO');
  const lo=Number(m[1]),hi=Number(m[2]??m[1]);if(!Number.isSafeInteger(hi)||lo>hi)throw errno('EIO');
  return [lo,hi];
 }).sort((a,b)=>a[0]-b[0]);
 let end=-1,total=0;
 for(const [lo,hi] of ranges){if(hi<=end)continue;total+=hi-Math.max(lo,end+1)+1;end=hi;}
 if(!Number.isSafeInteger(total)||total<=0)throw errno('EIO');
 return total;
}
export const processorCounts=(ctx:CommandContext):ProcessorCounts=>({
 // The kernel has no affinity mask ABI. 0 is the upstream fallback sentinel.
 affinity:async()=>0,
 online:async()=>cpuListCount(await ctx.fs.readFile('/sys/devices/system/cpu/online',ctx.caller)),
 configured:async()=>cpuListCount(await ctx.fs.readFile('/sys/devices/system/cpu/possible',ctx.caller)),
});
