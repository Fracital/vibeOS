// util-linux 2.41.5 sys-utils/lscpu.c
import type {CommandResult} from "../coreutils/common";
import {getopt,int32,bad,ok,errno,UsageError} from "../util-linux/getopt";
const help="\nUsage:\n lscpu [options]\n\nDisplay information about the CPU architecture.\n\nOptions:\n -a, --all               print both online and offline CPUs (default for -e)\n -b, --online            print online CPUs only (default for -p)\n -B, --bytes             print sizes in bytes rather than in human readable format\n -C, --caches[=<list>]   info about caches in extended readable format\n -c, --offline           print offline CPUs only\n -J, --json              use JSON for default or extended format\n -e, --extended[=<list>] print out an extended readable format\n -p, --parse[=<list>]    print out a parsable format\n -r, --raw               use raw output format (for -e, -p and -C)\n -s, --sysroot <dir>     use specified directory as system root\n -x, --hex               print hexadecimal masks rather than lists of CPUs\n -y, --physical          print physical instead of logical IDs\n     --hierarchic[=when] use subsections in summary (auto, never, always)\n     --output-all        print all available columns for -e, -p or -C\n\n -h, --help              display this help\n -V, --version           display version\n\nAvailable output columns for -e or -p:\n      BOGOMIPS  crude measurement of CPU speed\n           CPU  logical CPU number\n          CORE  logical core number\n        SOCKET  logical socket number\n       CLUSTER  logical cluster number\n          NODE  logical NUMA node number\n          BOOK  logical book number\n        DRAWER  logical drawer number\n         CACHE  shows how caches are shared between CPUs\n  POLARIZATION  CPU dispatching mode on virtual hardware\n       ADDRESS  physical address of a CPU\n    CONFIGURED  shows if the hypervisor has allocated the CPU\n        ONLINE  shows if Linux currently makes use of the CPU\n           MHZ  shows the current MHz of the CPU\n      SCALMHZ%  shows scaling percentage of the CPU frequency\n        MAXMHZ  shows the maximum MHz of the CPU\n        MINMHZ  shows the minimum MHz of the CPU\n     MODELNAME  shows CPU model name\n\nAvailable output columns for -C:\n      ALL-SIZE  size of all system caches\n         LEVEL  cache level\n          NAME  cache name\n      ONE-SIZE  size of one cache\n          TYPE  cache type\n          WAYS  ways of associativity\n  ALLOC-POLICY  allocation policy\n  WRITE-POLICY  write policy\n      PHY-LINE  number of physical cache lines per cache tag\n          SETS  number of sets in the cache (lines in a set have the same cache index)\n COHERENCY-SIZE  minimum amount of data in bytes transferred from memory to cache\n\nFor more details see lscpu(1).\n";
import type {DataIO} from '../dataIO';
import {table,type Cell} from './table';
import {cpulist_parse,cpulist_create,cpumask_create} from './cpuset';
const allCols=['BOGOMIPS','CPU','CORE','SOCKET','CLUSTER','NODE','BOOK','DRAWER','CACHE','POLARIZATION','ADDRESS','CONFIGURED','ONLINE','MHZ','SCALMHZ%','MAXMHZ','MINMHZ','MODELNAME'];
export interface CpuIO extends DataIO {architecture?():Promise<string|null>}
export async function main(argv:readonly string[],io:CpuIO):Promise<CommandResult>{
 let mode='summary',filter='',json=false,raw=false,hex=false,physical=false,root='',outarg:string|undefined,all=false;
 const opts=[{short:'a',long:'all'},{short:'b',long:'online'},{short:'B',long:'bytes'},{short:'c',long:'offline'},{short:'C',long:'caches',arg:'optional' as const},{short:'e',long:'extended',arg:'optional' as const},{short:'p',long:'parse',arg:'optional' as const},{short:'J',long:'json'},{short:'r',long:'raw'},{short:'s',long:'sysroot',arg:'required' as const},{short:'x',long:'hex'},{short:'y',long:'physical'},{short:'allcols',long:'output-all'},{short:'hierarchic',long:'hierarchic',arg:'optional' as const}],err=(s:string,h=false)=>bad('lscpu',s,h),seen=new Set<string>();
 try{for(const {option:o,value:v,provided} of getopt(argv,opts,true)){for(const g of ['Cep','abc'])if(g.includes(o)&&[...g].some(c=>c!==o&&seen.has(c)))return err('mutually exclusive arguments: '+[...g].map(c=>'--'+opts.find(x=>x.short===c)!.long).join(' '));seen.add(o);switch(o){case 'h':return ok(help);case 'V':return ok('lscpu from util-linux 2.41.5\n');case 'a':case 'b':case 'c':filter=o;break;case 'e':case 'p':case 'C':mode=o;if(provided)outarg=v.replace(/^=/,'');break;case 'J':json=true;break;case 'r':raw=true;break;case 's':root=v.replace(/\/$/,'');break;case 'x':hex=true;break;case 'y':physical=true;break;case 'allcols':all=true;break;case 'hierarchic':if(provided&&!['auto','never','always'].includes(v))return err('unsupported --hierarchic argument');break;}}}catch(e){if(e instanceof UsageError)return err(e.message,e.help);throw e;}
 if(filter&&mode!=='e'&&mode!=='p')return err('options --all, --online and --offline may only be used with options --extended or --parse.');
 if(mode==='C')return err('CPU cache topology provider unavailable');
 const base=root+'/sys/devices/system/cpu';
 const read=async(p:string)=>{try{return (await io.read(p)).trim();}catch{return null;}};
 let possible: Set<number>|null=null;try{possible=cpulist_parse((await io.read(base+'/possible')).trim(),1048576);}catch(e){return err('failed to determine number of CPUs: /sys/devices/system/cpu/possible: '+errno(e));}
 if(!possible||!possible.size)return err('failed to determine number of CPUs');
 const presentText=await read(base+'/present'),onlineText=await read(base+'/online');
 const present=presentText===null?possible:cpulist_parse(presentText,1048576),online=onlineText===null?null:onlineText===''?new Set<number>():cpulist_parse(onlineText,1048576);
 if(!present||onlineText!==null&&!online)return err('invalid CPU list');
 const proc=await read(root+'/proc/cpuinfo'),info=new Map<number,Record<string,string>>();
 if(proc)for(const block of proc.split(/\n\s*\n/)){const attrs:Record<string,string>={};for(const line of block.split('\n')){const i=line.indexOf(':');if(i>=0)attrs[line.slice(0,i).trim()]=line.slice(i+1).trim();}if(/^\d+$/.test(attrs.processor??''))info.set(Number(attrs.processor),attrs);}
 if(mode==='summary'){
  // Never fill physical architecture, caches or NUMA with browser guesses.
  const arch=root?null:await io.architecture?.()??null;
  const rows:[string,string][]=[];if(arch)rows.push(['Architecture:',arch]);rows.push(['CPU(s):',String(possible.size)]);
  if(online){rows.push(['On-line CPU(s) list:',hex?cpumask_create(online):cpulist_create(online)]);const off=new Set([...present].filter(c=>!online.has(c)));if(off.size)rows.push(['Off-line CPU(s) list:',hex?cpumask_create(off):cpulist_create(off)]);}
  const first=info.values().next().value;for(const [k,label] of [['vendor_id','Vendor ID:'],['model name','Model name:'],['cpu family','CPU family:'],['model','Model:'],['stepping','Stepping:'],['flags','Flags:']])if(first?.[k])rows.push([label,first[k]]);
  if(json)return ok(table('lscpu',['FIELD','DATA'],rows,{json:true}));
  const width=Math.max(...rows.map(r=>r[0].length))+2;return ok(rows.map(([k,v])=>k.padEnd(width)+v+'\n').join(''));
 }
 const columns=outarg?outarg.toUpperCase().split(','):all?allCols.slice():mode==='p'?['CPU','CORE','SOCKET','NODE']:['CPU','ONLINE','CORE','SOCKET','NODE'];
 for(const c of columns)if(!allCols.includes(c))return err('unknown column: '+c);
 if(!filter)filter=mode==='p'?'b':'a';
 const ids=[...possible].sort((a,b)=>a-b).filter(c=>present.has(c)&&(!online||filter==='a'||(filter==='b')===online.has(c)));
 const coreIds=new Map<string,number>(),socketIds=new Map<string,number>();
 const rows:Cell[][]=[];
 for(const cpu of ids){
  const p=base+'/cpu'+cpu,a=info.get(cpu)??{},core=await read(p+'/topology/core_id'),socket=await read(p+'/topology/physical_package_id');
  const id=(map:Map<string,number>,key:string|null,raw:string|null)=>{if(key===null||raw===null)return null;if(physical)return Number(raw);if(!map.has(key))map.set(key,map.size);return map.get(key)!;};
  let node:number|null=null;try{const n=(await io.list(p)).find(x=>/^node\d+$/.test(x));if(n)node=Number(n.slice(4));}catch{}
  const cur=await read(p+'/cpufreq/scaling_cur_freq'),max=await read(p+'/cpufreq/cpuinfo_max_freq'),min=await read(p+'/cpufreq/cpuinfo_min_freq');
  const freq=(v:string|null)=>v!==null&&Number.isFinite(Number(v))?(Number(v)/1000).toFixed(4):null;
  const value:Record<string,Cell>={CPU:cpu,ONLINE:online?online.has(cpu):null,CORE:id(coreIds,core===null?null:(socket??'')+':'+core,core),SOCKET:id(socketIds,socket,socket),NODE:node,BOGOMIPS:a.bogomips===undefined?null:Number(a.bogomips).toFixed(2),MHZ:freq(cur)??(a['cpu MHz']?Number(a['cpu MHz']).toFixed(4):null),MAXMHZ:freq(max),MINMHZ:freq(min),MODELNAME:a['model name']??null,'SCALMHZ%':cur&&max&&Number(max)>0?(100*Number(cur)/Number(max)).toFixed(0)+'%':null};
  rows.push(columns.map(c=>value[c]??null));
 }
 if(mode==='p'){const headers=columns.map(c=>['CPU','BOGOMIPS','NODE'].includes(c)&&c!=='NODE'?c:c[0]+c.slice(1).toLowerCase());return ok('# The following is the parsable format, which can be fed to other\n# programs. Each different item in every column has an unique ID\n# starting usually from zero.\n# '+headers.join(',')+'\n'+rows.map(row=>row.map(v=>v===null?'':typeof v==='boolean'?(v?'Y':'N'):String(v)).join(',')+'\n').join(''));}
 return ok(table('cpus',columns,rows,{json,raw,right:columns.filter(c=>c!=='MODELNAME')}));
}
