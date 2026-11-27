// util-linux 2.41.5 misc-utils/lslocks.c
import type {CommandResult} from "../coreutils/common";
import {getopt,int32,bad,ok,errno,UsageError} from "../util-linux/getopt";
const help="\nUsage:\n lslocks [options]\n\nList local system locks.\n\nOptions:\n -b, --bytes            print SIZE in bytes rather than in human readable format\n -J, --json             use JSON output format\n -i, --noinaccessible   ignore locks without read permissions\n -n, --noheadings       don't print headings\n -o, --output <list>    output columns (see --list-columns)\n     --output-all       output all columns\n -p, --pid <pid>        display only locks held by this process\n -r, --raw              use the raw output format\n -u, --notruncate       don't truncate text in columns\n\n -H, --list-columns     list the available columns\n -h, --help             display this help\n -V, --version          display version\n\nFor more details see lslocks(8).\n";
import type {DataIO} from '../dataIO';
import {table,humanSize,type Cell} from './table';
const cols=['COMMAND','PID','TYPE','SIZE','INODE','MAJ:MIN','MODE','M','START','END','PATH','BLOCKER','HOLDERS'];
const defaults=['COMMAND','PID','TYPE','SIZE','MODE','M','START','END','PATH'];
export interface LockIO extends DataIO{
 fdInfo(path:string):Promise<{inode:bigint;size:bigint;path:string}>;
}
interface Lock{ id:number;type:string;mandatory:boolean;mode:string;pid:number;major:number;minor:number;inode:bigint;start:bigint;end:bigint;blocked:boolean;command?:string;fd?:number }
export function parseLock(line:string):Lock|null{
 const m=/^\s*(\d+):\s+(?:(->)\s+)?(\S+)\s+(\S+)\s+(\S+)\s+(-?\d+)\s+([0-9a-f]+):([0-9a-f]+):(\d+)\s+(\d+|EOF)\s+(\d+|EOF)\s*$/i.exec(line);
 if(!m)return null;return {id:Number(m[1]),blocked:!!m[2],type:m[3],mandatory:m[4][0]==='M',mode:m[5],pid:Number(m[6]),major:parseInt(m[7],16),minor:parseInt(m[8],16),inode:BigInt(m[9]),start:m[10]==='EOF'?0n:BigInt(m[10]),end:m[11]==='EOF'?0n:BigInt(m[11])};
}
const equal=(a:Lock,b:Lock)=>a.type===b.type&&a.mode===b.mode&&a.mandatory===b.mandatory&&a.blocked===b.blocked&&a.major===b.major&&a.minor===b.minor&&a.inode===b.inode&&a.start===b.start&&a.end===b.end;
export async function main(argv:readonly string[],io:LockIO):Promise<CommandResult>{
 let bytes=false,json=false,raw=false,noheadings=false,noInaccessible=false,pid=0,columns=defaults.slice(),outarg:string|undefined,list=false;
 const opts=[{short:'b',long:'bytes'},{short:'J',long:'json'},{short:'i',long:'noinaccessible'},{short:'n',long:'noheadings'},{short:'o',long:'output',arg:'required' as const},{short:'all',long:'output-all'},{short:'p',long:'pid',arg:'required' as const},{short:'r',long:'raw'},{short:'u',long:'notruncate'},{short:'H',long:'list-columns'}],err=(s:string,h=false)=>bad('lslocks',s,h);
 try{for(const {option:o,value:v} of getopt(argv,opts,true)){switch(o){case 'h':return ok(help);case 'V':return ok('lslocks from util-linux 2.41.5\n');case 'b':bytes=true;break;case 'J':json=true;break;case 'r':raw=true;break;case 'i':noInaccessible=true;break;case 'n':noheadings=true;break;case 'p':pid=int32(v,'invalid PID argument');break;case 'o':outarg=v;break;case 'all':columns=cols.slice();break;case 'H':list=true;break;}if(json&&raw)return err('mutually exclusive arguments: --json --raw');}}catch(e){if(e instanceof UsageError)return err(e.message,e.help);throw e;}
 if(list){const descriptions=['command of the process holding the lock','PID of the process holding the lock','kind of lock','size of the lock, use <number> if --bytes is given','inode number','major:minor device number','lock access mode','mandatory state of the lock: 0 (none), 1 (set)','relative byte offset of the lock','ending offset of the lock','path of the locked file','PID of the process blocking the lock','holders of the lock'];const types=['<string>','<integer>','<string>','<string|number>','<integer>','<string>','<string>','<boolean>','<integer>','<integer>','<string>','<integer>','<string>'];return ok(table('lslocks-columns',['HOLDER','TYPE','DESCRIPTION'],cols.map((c,i)=>[c,types[i],descriptions[i]]),{json,raw,noheadings:true,right:['HOLDER']}));}
 if(outarg)columns=outarg.startsWith('+')?[...columns,...outarg.slice(1).toUpperCase().split(',')]:outarg.toUpperCase().split(',');
 for(const c of columns)if(!cols.includes(c))return err('unknown column: '+c);
 let content:string;try{content=await io.read('/proc/locks');}catch{return err('kernel lock inventory unavailable');}
 const locks=content.split('\n').filter(s=>s.trim()).map(parseLock);if(locks.some(l=>!l))return err('failed to parse /proc/locks');
 if(!locks.length)return ok();
 const holders:Lock[]=[];
 const tryList=async(p:string)=>{try{return await io.list(p);}catch{return [];}};
 const tryRead=async(p:string)=>{try{return await io.read(p);}catch{return null;}};
 for(const p of await tryList('/proc'))if(/^\d+$/.test(p)){
  const command=(await tryRead('/proc/'+p+'/comm'))?.trimEnd();if(!command)continue;
  for(const fd of await tryList('/proc/'+p+'/fdinfo'))if(/^\d+$/.test(fd)){
   const s=await tryRead('/proc/'+p+'/fdinfo/'+fd);if(!s)continue;
   for(const l of s.split('\n'))if(l.startsWith('lock:\t')){const lock=parseLock(l.slice(6));if(lock)holders.unshift({...lock,pid:Number(p),command,fd:Number(fd)});}
  }
 }
 let mounts:string|null=null;const rows:Cell[][]=[];
 for(const lock of (locks as Lock[]).reverse()){
  const h=holders.filter(x=>equal(lock,x));
  let command=lock.pid>0?(await tryRead('/proc/'+lock.pid+'/comm'))?.trimEnd():undefined;
  if(!lock.blocked&&!command&&h.length){lock.pid=h[0].pid;command=h[0].command;}
  if(pid&&lock.pid!==pid)continue;
  let path:string|null=null,size=0n;
  if(lock.pid>0)for(const fd of await tryList('/proc/'+lock.pid+'/fd'))if(/^\d+$/.test(fd)&&Number(fd)>0)try{const s=await io.fdInfo('/proc/'+lock.pid+'/fd/'+fd);if(s.inode===lock.inode){path=s.path;size=s.size;break;}}catch{}
  if(!path&&noInaccessible)continue;
  if(!path){mounts??=await tryRead('/proc/self/mountinfo')??'';const match=mounts.split('\n').reverse().map(s=>s.split(' ')).find(a=>a[2]===lock.major+':'+lock.minor);path=match?match[4]+'...':null;}
  const blocker=lock.blocked?(locks as Lock[]).find(l=>l.id===lock.id&&!l.blocked)?.pid:null;
  const values:Record<string,Cell>={COMMAND:command??(lock.pid>0?'(unknown)':'(undefined)'),PID:lock.pid,TYPE:lock.type,SIZE:size?bytes?size:humanSize(size):null,INODE:lock.inode,'MAJ:MIN':json||raw?lock.major+':'+lock.minor:String(lock.major).padStart(3)+':'+String(lock.minor).padEnd(3),MODE:lock.mode+(lock.blocked?'*':''),M:json?lock.mandatory:Number(lock.mandatory),START:lock.start,END:lock.end,PATH:path,BLOCKER:blocker||null,HOLDERS:h.length?h.map(x=>x.pid+','+x.command+','+x.fd).join('\n'):null};
  rows.push(columns.map(c=>values[c]));
 }
 return ok(table('locks',columns,rows,{json,raw,noheadings,right:['PID','TYPE','SIZE','INODE','START','END','BLOCKER']}));
}
