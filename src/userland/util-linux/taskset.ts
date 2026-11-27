// util-linux 2.41.5 schedutils/taskset.c. GPL-2.0-only.
// Copyright (C) 2004 Robert Love, 2010 Karel Zak.
import type { CommandResult } from '../coreutils/common';
import {bad,ok,errno,getopt,int32,UsageError} from './getopt';
const usage="Usage: taskset [options] [mask | cpu-list] [pid|cmd [args...]]\n\n\nShow or change the CPU affinity of a process.\n\nOptions:\n -a, --all-tasks         operate on all the tasks (threads) for a given pid\n -p, --pid               operate on existing given pid\n -c, --cpu-list          display and specify cpus in list format\n -h, --help              display this help\n -V, --version           display version\n\nThe default behavior is to run a new command:\n    taskset 03 sshd -b 1024\nYou can retrieve the mask of an existing task:\n    taskset -p 700\nOr set it:\n    taskset -p 03 700\nList format uses a comma-separated list instead of a mask:\n    taskset -pc 0,3,7-11 700\nRanges in list format can take a stride argument:\n    e.g. 0-31:2 is equivalent to mask 0x55555555\n\nFor more details see taskset(1).\n";
import {cpulist_create,cpumask_create,cpulist_parse,cpumask_parse} from './cpuset';
export interface TasksetIO {
 pid():number; maxCPUs():Promise<number>;
 getaffinity(pid:number):Promise<Set<number>>;
 setaffinity(pid:number,cpus:ReadonlySet<number>):Promise<void>;
 tids(pid:number):Promise<number[]>;
 noSetAffinity(pid:number):Promise<boolean>;
 exec(argv:string[]):Promise<CommandResult>;
}
export async function main(argv:readonly string[],io:TasksetIO):Promise<CommandResult>{
 const r=ok();let pid=0,list=false,all=false,args:string[]=[];
 try{const it=getopt(argv,[{short:'a',long:'all-tasks'},{short:'p',long:'pid'},{short:'c',long:'cpu-list'}]);for(;;){const n=it.next();if(n.done){args=n.value;break;}switch(n.value.option){
  case 'h':return ok(usage);case 'V':return ok('taskset from util-linux 2.41.5\n');case 'a':all=true;break;case 'c':list=true;break;case 'p':pid=int32(argv.at(-1)??'','invalid PID argument');break;
 }}}catch(e){if(e instanceof UsageError)return bad('taskset',e.message,e.help);throw e;}
 if((!pid&&args.length<2)||(pid&&(args.length<1||args.length>2)))return bad('taskset','bad usage',true);
 const max=await io.maxCPUs();if(!Number.isInteger(max)||max<=0)return bad('taskset','cannot determine NR_CPUS; aborting');
 const getOnly=args.length===1,cpus=getOnly?null:(list?cpulist_parse:cpumask_parse)(args[0],Math.ceil(max/64)*64);
 if(!getOnly&&!cpus)return bad('taskset','failed to parse CPU '+(list?'list':'mask')+': '+args[0]);
 const targets=all&&pid?await io.tids(pid):[pid];
 const print=(p:number,cpus:Set<number>,fresh:boolean)=>{r.stdout+="pid "+(p||io.pid())+"'s "+(fresh?'new':'current')+' affinity '+(list?'list: '+cpulist_create(cpus):'mask: '+cpumask_create(cpus))+'\n';};
 const err=(p:number,set:boolean,e:unknown)=>{r.stderr+="taskset: failed to "+(set?'set':'get')+' pid '+(p||io.pid())+"'s affinity: "+errno(e)+'\n';r.status=1;return r;};
 for(const p of targets){
  if(p)try{print(p,await io.getaffinity(p),false);}catch(e){return err(p,false,e);}
  if(getOnly)continue;
  try{await io.setaffinity(p,cpus!);}catch(e){if(errno(e)!=='Operation not permitted'&&await io.noSetAffinity(p)){r.stderr+='taskset: affinity cannot be set due to PF_NO_SETAFFINITY flag set\n';e=Error('EINVAL');}return err(p,true,e);}
  if(p)try{print(p,await io.getaffinity(p),true);}catch(e){return err(p,false,e);}
 }
 if(!pid){try{return await io.exec(args.slice(1));}catch(e){return bad('taskset','failed to execute '+args[1]+': '+errno(e),false,errno(e)==='No such file or directory'?127:126);}}
 return r;
}
