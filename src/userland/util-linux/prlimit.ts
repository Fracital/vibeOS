/*
 * SPDX-License-Identifier: GPL-2.0-or-later
 *
 * This program is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation; either version 2 of the License, or
 * (at your option) any later version.
 *
 * Copyright (C) 2011 Davidlohr Bueso <dave@gnu.org>
 *
 * prlimit - get/set process resource limits.
 */
import type {CommandResult} from '../coreutils/common';
import {bad,ok,errno,getopt,int32,UsageError,type Option} from './getopt';
const usage="\nUsage:\n prlimit [options] [--<resource>=<limit>] [-p PID]\n prlimit [options] [--<resource>=<limit>] COMMAND\n\nShow or change the resource limits of a process.\n\nOptions:\n -p, --pid <pid>        process id\n -o, --output <list>    define which output columns to use\n     --noheadings       don't print headings\n     --raw              use the raw output format\n     --verbose          verbose output\n -h, --help             display this help\n -V, --version          display version\n\nResources:\n -c, --core             maximum size of core files created\n -d, --data             maximum size of a process's data segment\n -e, --nice             maximum nice priority allowed to raise\n -f, --fsize            maximum size of files written by the process\n -i, --sigpending       maximum number of pending signals\n -l, --memlock          maximum size a process may lock into memory\n -m, --rss              maximum resident set size\n -n, --nofile           maximum number of open files\n -q, --msgqueue         maximum bytes in POSIX message queues\n -r, --rtprio           maximum real-time scheduling priority\n -s, --stack            maximum stack size\n -t, --cpu              maximum amount of CPU time in seconds\n -u, --nproc            maximum number of user processes\n -v, --as               size of virtual memory\n -x, --locks            maximum number of file locks\n -y, --rttime           CPU time in microseconds a process scheduled\n                        under real-time scheduling\n\nArguments:\n <limit> is defined as a range soft:hard, soft:, :hard or a value to\n         define both limits (e.g. -e=0:10 -r=:10).\n\nAvailable output columns:\n DESCRIPTION  resource description\n    RESOURCE  resource name\n        SOFT  soft limit\n        HARD  hard limit (ceiling)\n       UNITS  units\n\nFor more details see prlimit(1).\n";
export const INFINITY=(1n<<64n)-1n;
const descriptors=[
 ['AS','address space limit','bytes','v'],['CORE','max core file size','bytes','c'],['CPU','CPU time','seconds','t'],
 ['DATA','max data size','bytes','d'],['FSIZE','max file size','bytes','f'],['LOCKS','max number of file locks held','locks','x'],
 ['MEMLOCK','max locked-in-memory address space','bytes','l'],['MSGQUEUE','max bytes in POSIX mqueues','bytes','q'],
 ['NICE','max nice prio allowed to raise','','e'],['NOFILE','max number of open files','files','n'],['NPROC','max number of processes','processes','u'],
 ['RSS','max resident set size','bytes','m'],['RTPRIO','max real-time priority','','r'],['RTTIME','timeout for real-time tasks','microsecs','y'],
 ['SIGPENDING','max number of pending signals','signals','i'],['STACK','max stack size','bytes','s']
] as const;
type Resource=typeof descriptors[number][0];
type Limit={soft:bigint;hard:bigint};
export interface PrlimitIO {pid():number;get(pid:number,resource:Resource):Promise<Limit>;set(pid:number,resource:Resource,limit:Limit):Promise<void>;exec(argv:string[]):Promise<CommandResult>;}
function parseNumber(s:string):bigint|null{if(s==='unlimited')return INFINITY;if(!/^[ \t]*[+-]?\d+$/.test(s))return null;const n=BigInt(s.trim());if(n>INFINITY||n< -INFINITY)return null;return BigInt.asUintN(64,n);}
export function get_range(s:string):{soft:bigint|null;hard:bigint|null}|null{
 s=s.replace(/^=/,'');const values=s.split(':');if(values.length===1){const n=parseNumber(values[0]);return n===null?null:{soft:n,hard:n};}
 if(values.length!==2||!values[0]&&!values[1])return null;
 const soft=values[0]?parseNumber(values[0]):null,hard=values[1]?parseNumber(values[1]):null;
 if(values[0]&&soft===null||values[1]&&hard===null)return null;return {soft,hard};
}
const format=(n:bigint)=>n===INFINITY?'unlimited':n.toString();
const cols=['RESOURCE','DESCRIPTION','SOFT','HARD','UNITS'];
export async function main(argv:readonly string[],io:PrlimitIO):Promise<CommandResult>{
 let pid=0,raw=false,noheadings=false,verbose=false,columns=cols.slice(),args:string[]=[];
 const limits:{desc:typeof descriptors[number];newLimit:{soft:bigint|null;hard:bigint|null}|null}[]=[];
 const options:Option[]=[{short:'p',long:'pid',arg:'required'},{short:'o',long:'output',arg:'required'},{short:'raw',long:'raw'},{short:'noheadings',long:'noheadings'},{short:'verbose',long:'verbose'},...descriptors.map(d=>({short:d[3],long:d[0].toLowerCase(),arg:'optional' as const}))];
 try{
  const it=getopt(argv,options);for(;;){const n=it.next();if(n.done){args=n.value;break;}const {option:o,value:v,provided}=n.value;
   if(o==='h')return ok(usage);if(o==='V')return ok('prlimit from util-linux 2.41.5\n');
   if(o==='p'){if(pid)return bad('prlimit','option --pid may be specified only once');pid=int32(v,'invalid PID argument');}
   else if(o==='o'){const values=v.split(',').map(s=>s.toUpperCase());for(const c of values)if(!cols.includes(c))return bad('prlimit','unknown column: '+c);columns=values;}
   else if(o==='raw')raw=true;else if(o==='noheadings')noheadings=true;else if(o==='verbose')verbose=true;
   else {const desc=descriptors.find(d=>d[3]===o)!;const explicit=provided;const newLimit=explicit?get_range(v):null;if(explicit&&!newLimit)return bad('prlimit','failed to parse '+desc[0]+' limit');limits.push({desc,newLimit});}
  }
 }catch(e){if(e instanceof UsageError)return bad('prlimit',e.message,e.help);throw e;}
 if(args.length&&pid)return bad('prlimit','options --pid and COMMAND are mutually exclusive');
 if(!limits.length)for(const desc of descriptors)limits.push({desc,newLimit:null});
 const r=ok(),rows:string[][]=[];
 for(const {desc,newLimit} of limits){
  const name=desc[0];
  if(newLimit){
   let old:Limit|undefined;if(newLimit.soft===null||newLimit.hard===null)try{old=await io.get(pid,name);}catch(e){return {...r,stderr:'prlimit: failed to get old '+name+' limit: '+errno(e)+'\n',status:1};}
   const value={soft:newLimit.soft??old!.soft,hard:newLimit.hard??old!.hard};
   if(value.soft>value.hard)return {...r,stderr:'prlimit: the soft limit '+name+' cannot exceed the hard limit\n',status:1};
   if(verbose)r.stdout+='New '+name+' limit for pid '+(pid||io.pid())+': <'+format(value.soft)+':'+format(value.hard)+'>\n';
   try{await io.set(pid,name,value);}catch(e){return {...r,stderr:'prlimit: failed to set the '+name+' resource limit: '+errno(e)+'\n',status:1};}
  }else{
   let value:Limit;try{value=await io.get(pid,name);}catch(e){return {...r,stderr:'prlimit: failed to get the '+name+' resource limit: '+errno(e)+'\n',status:1};}
   const all=[name,desc[1],format(value.soft),format(value.hard),desc[2]];rows.push(columns.map(c=>all[cols.indexOf(c)]));
  }
 }
 if(rows.length){
  const widths=columns.map((c,i)=>Math.max(noheadings?0:c.length,...rows.map(row=>row[i].length)));
  const line=(row:string[])=>raw?row.map(s=>s.replace(/[ \t\\]/g,c=>'\\x'+c.charCodeAt(0).toString(16).padStart(2,'0'))).join(' ')+'\n':row.map((s,i)=>['SOFT','HARD'].includes(columns[i])?s.padStart(widths[i]):i===row.length-1?s:s.padEnd(widths[i])).join(' ')+'\n';
  if(!noheadings)r.stdout+=line(columns);for(const row of rows)r.stdout+=line(row);
 }
 if(args.length)try{const result=await io.exec(args);return {...result,stdout:r.stdout+result.stdout,stderr:r.stderr+result.stderr};}catch(e){return {...r,stderr:'prlimit: failed to execute '+args[0]+': '+errno(e)+'\n',status:errno(e)==='No such file or directory'?127:126};}
 return r;
}
