// GNU coreutils 9.7 lib/readutmp.c and readutmp.h, Linux utmpx32 branch.
// Copyright (C) 1992-2025 Free Software Foundation, Inc. GPL-3.0-or-later.
export const UTMP_FILE='/var/run/utmp',WTMP_FILE='/var/log/wtmp';
export const BOOT_TIME=2,NEW_TIME=3,INIT_PROCESS=5,LOGIN_PROCESS=6,USER_PROCESS=7,DEAD_PROCESS=8,RUN_LVL=1;
export interface UtmpEntry {user:string;id:string;line:string;host:string;time:number;pid:number;session:number;type:number;termination:number;exit:number}
export interface UtmpIO {readUtmp(path:string,checkPids:boolean):Promise<UtmpEntry[]>}
export const isUserProcess=(u:UtmpEntry)=>u.type===USER_PROCESS&&u.user.length>0;
export const extract_trimmed_name=(u:UtmpEntry)=>u.user.replace(/ +$/,'');
const decoder=new TextDecoder('utf-8',{ignoreBOM:true});
function text(b:Uint8Array,start:number,len:number):string{
 const field=b.subarray(start,start+len),end=field.indexOf(0);
 return decoder.decode(end<0?field:field.subarray(0,end));
}
// GNU's glibc-compatible record has a 32-bit timestamp, on both x86 and
// x86_64. A trailing incomplete record is ignored by getutxent.
export function readUtmp32(bytes:Uint8Array):UtmpEntry[]{
 const entries:UtmpEntry[]=[];
 for(let pos=0;pos+384<=bytes.length;pos+=384){
  const record=bytes.subarray(pos,pos+384),d=new DataView(record.buffer,record.byteOffset,record.byteLength);
  entries.push({type:d.getInt16(0,true),pid:d.getInt32(4,true),line:text(record,8,32),id:text(record,40,4),user:text(record,44,32),host:text(record,76,256),termination:d.getInt16(332,true),exit:d.getInt16(334,true),session:d.getInt32(336,true),time:d.getUint32(340,true)});
 }
 return entries;
}
export async function read_utmp_from_file(bytes:Uint8Array,checkPids:boolean,pidExists?:(pid:number)=>Promise<boolean>):Promise<UtmpEntry[]>{
 const entries=readUtmp32(bytes),out:UtmpEntry[]=[];
 for(const u of entries){
  if(checkPids&&isUserProcess(u)&&u.pid>0){
   if(!pidExists)throw Object.assign(Error('login PID validation unavailable'),{code:'ENOSYS'});
   if(!await pidExists(u.pid))continue;
  }
  out.push(u);
 }
 return out;
}
export interface LoginIO extends UtmpIO {
 ttyname():Promise<string|null>;
 ttyStat(path:string):Promise<{atime:number;mode:number;gid:number}>;
 ttyGroup():Promise<number|null>;
 canonicalHost(host:string):Promise<string|null>;
 now():number;
 timeString(seconds:number):string;
 timeWidth:number;
}
export const pad2=(n:number)=>String(n).padStart(2,'0');
export function cTimeString(seconds:number,utc=false):string{
 const d=new Date(seconds*1000);
 if(!Number.isFinite(d.getTime()))return String(seconds);
 const month=utc?d.getUTCMonth():d.getMonth(),day=utc?d.getUTCDate():d.getDate(),hour=utc?d.getUTCHours():d.getHours(),minute=utc?d.getUTCMinutes():d.getMinutes();
 return ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][month]+' '+String(day).padStart(2)+' '+pad2(hour)+':'+pad2(minute);
}
export const ttyPath=(line:string)=>{const space=line.indexOf(' '),p=space<0?line:line.slice(space+1);return p.startsWith('/')?p:'/dev/'+p;};
export async function hostString(host:string,lookup:boolean,io:LoginIO):Promise<string>{
 const i=host.indexOf(':'),hostname=i<0?host:host.slice(0,i),display=i<0?'':host.slice(i);
 if(!hostname||!lookup)return host;
 return (await io.canonicalHost(hostname)??hostname)+display;
}
