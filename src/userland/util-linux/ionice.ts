// util-linux 2.41.5 schedutils/ionice.c. GPL-2.0-only.
// Copyright (C) 2005 Jens Axboe.
import type { CommandResult } from '../coreutils/common';
import {bad,ok,errno,getopt,int32,UsageError} from './getopt';
const usage="\nUsage:\n ionice [options] -p <pid>...\n ionice [options] -P <pgid>...\n ionice [options] -u <uid>...\n ionice [options] <command>\n\nShow or change the I/O-scheduling class and priority of a process.\n\nOptions:\n -c, --class <class>    name or number of scheduling class,\n                          0: none, 1: realtime, 2: best-effort, 3: idle\n -n, --classdata <num>  priority (0..7) in the specified scheduling class,\n                          only for the realtime and best-effort classes\n -p, --pid <pid>...     act on these already running processes\n -P, --pgid <pgrp>...   act on already running processes in these groups\n -t, --ignore           ignore failures\n -u, --uid <uid>...     act on already running processes owned by these users\n\n -h, --help             display this help\n -V, --version          display version\n\nFor more details see ionice(1).\n";
export interface IoniceIO {get(who:number,which:number):Promise<number>;set(who:number,which:number,value:number):Promise<void>;exec(argv:string[]):Promise<CommandResult>}
const classes=['none','realtime','best-effort','idle'];
export async function main(argv:readonly string[],io:IoniceIO):Promise<CommandResult>{
 let data=4,set=0,ioclass=2,which=0,who=0,tolerant=false,invalid='',args:string[]=[];const r=ok();
 try{
  const it=getopt(argv,[{short:'n',long:'classdata',arg:'required'},{short:'c',long:'class',arg:'required'},{short:'p',long:'pid',arg:'required'},{short:'P',long:'pgid',arg:'required'},{short:'u',long:'uid',arg:'required'},{short:'t',long:'ignore'}]);
  for(;;){const n=it.next();if(n.done){args=n.value;break;}const {option:o,value:v}=n.value;
   switch(o){
    case 'h':return ok(usage);case 'V':return ok('ionice from util-linux 2.41.5\n');case 't':tolerant=true;break;
    case 'n':data=int32(v,'invalid class data argument');set|=1;break;
    case 'c':ioclass=/^[0-9]/.test(v)?int32(v,'invalid class argument'):classes.indexOf(v.toLowerCase());if(ioclass<0)return bad('ionice',"unknown scheduling class: '"+v+"'");set|=2;break;
    case 'p':case 'P':case 'u':if(who)return bad('ionice','can handle only one of pid, pgid or uid at once');who=o==='p'?1:o==='P'?2:3;invalid='invalid '+['','PID','PGID','UID'][who]+' argument';which=int32(v,invalid);break;
   }
  }
 }catch(e){if(e instanceof UsageError)return bad('ionice',e.message,e.help);throw e;}
 const warn=(s:string)=>{r.stderr+='ionice: '+s+'\n';};
 if(ioclass===0||ioclass===3){if((set&1)&&!tolerant)warn('ignoring given class data for '+classes[ioclass]+' class');data=ioclass===0?0:7;}
 else if(ioclass!==1&&ioclass!==2&&!tolerant)warn('unknown prio class '+ioclass);
 const query=async(w:number,p:number)=>{const n=await io.get(w,p),c=n>>13;const name=classes[c]??'unknown';r.stdout+=name+(c===3?'':': prio '+(n&8191))+'\n';};
 const change=async(w:number,p:number)=>{try{await io.set(w,p,(ioclass<<13)|data);}catch(e){if(!tolerant)throw e;}};
 try{
  if(!set&&!which&&!args.length)await query(1,0);
  else if(who){const fn=set?change:query;await fn(who,which);for(const a of args)await fn(who,int32(a,invalid));}
  else if(args.length){await change(1,0);try{const result=await io.exec(args);return {...result,stderr:r.stderr+result.stderr};}catch(e){warn('failed to execute '+args[0]+': '+errno(e));r.status=errno(e)==='No such file or directory'?127:126;}}
  else{warn('bad usage');r.stderr+="Try 'ionice --help' for more information.\n";r.status=1;}
 }catch(e){warn(e instanceof UsageError?e.message:(set||!who&&args.length?'ioprio_set':'ioprio_get')+' failed: '+errno(e));r.status=1;}
 return r;
}
