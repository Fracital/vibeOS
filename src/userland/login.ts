// Shared login-accounting adapter. No host user database or host identity.
import type { CommandContext } from './registry';
import { guestPath } from './input';
import { cTimeString, read_utmp_from_file, UTMP_FILE, isUserProcess } from './coreutils/readutmp';
import type { PinkyIO } from './coreutils/pinky';
import { errorCode } from './coreutils/canonicalize';
const unavailable=(what:string)=>Object.assign(Error(what+' unavailable'),{code:'ENOSYS'});

export async function guestUtmp(ctx:CommandContext,path:string,checkPids:boolean,defaultFile=path===UTMP_FILE){
 let data:Uint8Array;
 try{data=await ctx.fs.readFileBytes(guestPath(ctx,path),ctx.caller);}
 catch(e){
  if(errorCode(e)==='ENOENT'){
   // glibc getutxent treats an absent explicit file as an empty list.
   // A missing live guest utmp is not evidence that nobody logged in.
   if(!defaultFile)return [];
   throw unavailable('login accounting');
  }
  throw e;
 }
 return read_utmp_from_file(data,checkPids,async pid=>{
  const result=await ctx.kernelCall('vibe.proc.available',{path:'/proc/'+pid,field:null});
  if(typeof result!=='boolean')throw unavailable('login PID validation');
  return result;
 });
}
// procps-ng 4.0.4 library/uptime.c count_users, the build without systemd:
// getutent over the default utmp, no PID check. glibc's getutent returns no
// entries when the file cannot be opened, so an absent utmp counts 0 users.
export async function guestUserCount(ctx:CommandContext):Promise<number>{
 return (await guestUtmp(ctx,UTMP_FILE,false,false)).filter(isUserProcess).length;
}
export const loginIO=(ctx:CommandContext):PinkyIO=>({
 readUtmp:(path,checkPids)=>guestUtmp(ctx,path,checkPids),
 // The byte-stream registry does not expose fd 0's tty. A null return
 // would falsely report that this caller has no tty.
 ttyname:async()=>{throw unavailable('caller ttyname');},
 async ttyStat(path){
  const st=await ctx.vfs.stat(path,ctx.caller);
  // /dev terminal timestamps are synthetic until the PTY accounting
  // provider publishes actual access times. Report unknown idle time.
  return {mode:st.mode,gid:st.gid,atime:0};
 },
 async ttyGroup(){
  try{
   const group=(await ctx.fs.readFile('/etc/group',ctx.caller)).split('\n').map(s=>s.split(':')).find(p=>p[0]==='tty');
   return group&&/^\d+$/.test(group[2])?Number(group[2]):null;
  }catch(e){if(errorCode(e)==='ENOENT')return null;throw e;}
 },
 canonicalHost:async()=>{throw unavailable('guest DNS canonicalization');},
 now:()=>Date.now()/1000,
 timeString:seconds=>cTimeString(seconds,ctx.env.TZ==='UTC'||ctx.env.TZ==='UTC0'),
 timeWidth:12,
 async passwd(name){
  const row=(await ctx.fs.readFile('/etc/passwd',ctx.caller)).split('\n').map(s=>s.split(':')).find(p=>p.length===7&&p[0]===name);
  return row?{name:row[0],gecos:row[4],home:row[5],shell:row[6]}:null;
 },
 readText:path=>ctx.fs.readFile(guestPath(ctx,path),ctx.caller),
});
export async function guestHostid(ctx:CommandContext):Promise<bigint>{
 // glibc gethostid first reads a 32-bit identifier from /etc/hostid.
 // Its DNS-based fallback cannot identify the guest without a provider.
 let bytes:Uint8Array;
 try{bytes=await ctx.fs.readFileBytes('/etc/hostid',ctx.caller);}
 catch(e){if(errorCode(e)==='ENOENT')throw unavailable('guest hostid');throw e;}
 if(bytes.byteLength<4)throw unavailable('guest hostid');
 return BigInt(new DataView(bytes.buffer,bytes.byteOffset,4).getInt32(0,true));
}
