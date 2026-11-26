// util-linux 2.41.5 sys-utils/lsmem.c
import type {CommandResult} from "../coreutils/common";
import {getopt,int32,bad,ok,errno,UsageError} from "../util-linux/getopt";
const help="\nUsage:\n lsmem [options]\n\nList the ranges of available memory with their online status.\n\nOptions:\n -J, --json           use JSON output format\n -P, --pairs          use key=\"value\" output format\n -a, --all            list each individual memory block\n -b, --bytes          print SIZE in bytes rather than in human readable format\n -n, --noheadings     don't print headings\n -o, --output <list>  output columns\n     --output-all     output all columns\n -r, --raw            use raw output format\n -S, --split <list>   split ranges by specified columns\n -s, --sysroot <dir>  use the specified directory as system root\n     --summary[=when] print summary information (never,always or only)\n\n -h, --help           display this help\n -V, --version        display version\n\nAvailable output columns:\n      RANGE  start and end address of the memory range\n       SIZE  size of the memory range\n      STATE  online status of the memory range\n  REMOVABLE  memory is removable\n      BLOCK  memory block number or blocks range\n       NODE  numa node of memory\n      ZONES  valid zones for the memory range\n\nFor more details see lsmem(1).\n";
import type {DataIO} from '../dataIO';
import {table,humanSize,type Cell} from './table';
const allCols=['RANGE','SIZE','STATE','REMOVABLE','BLOCK','NODE','ZONES'];
const defaults=allCols.slice(0,5);
export async function main(argv:readonly string[],io:DataIO):Promise<CommandResult>{
 let all=false,bytes=false,json=false,pairs=false,raw=false,noheadings=false,summary=true,show=true,root='',columns=defaults.slice(),split:string[]|null=null,outarg:string|undefined;
 const opts=[{short:'a',long:'all'},{short:'b',long:'bytes'},{short:'J',long:'json'},{short:'n',long:'noheadings'},{short:'o',long:'output',arg:'required' as const},{short:'allcols',long:'output-all'},{short:'P',long:'pairs'},{short:'r',long:'raw'},{short:'s',long:'sysroot',arg:'required' as const},{short:'S',long:'split',arg:'required' as const},{short:'summary',long:'summary',arg:'optional' as const}];
 const seen=new Set<string>(),err=(s:string,h=false)=>bad('lsmem',s,h);
 try{const it=getopt(argv,opts,true);for(;;){const n=it.next();if(n.done){if(n.value.length)return err('bad usage',true);break;}const {option:o,value:v,provided}=n.value;for(const g of ['JPr','Sa'])if(g.includes(o)&&[...g].some(c=>c!==o&&seen.has(c)))return err('mutually exclusive arguments: '+[...g].map(c=>'--'+opts.find(x=>x.short===c)!.long).join(' '));seen.add(o);
 switch(o){case 'h':return ok(help);case 'V':return ok('lsmem from util-linux 2.41.5\n');case 'a':all=true;break;case 'b':bytes=true;break;case 'J':json=true;summary=false;break;case 'P':pairs=true;summary=false;break;case 'r':raw=true;summary=false;break;case 'n':noheadings=true;break;case 's':root=v.replace(/\/$/,'');break;case 'o':outarg=v;break;case 'allcols':columns=allCols.slice();break;case 'S':split=v.toUpperCase().split(',');break;case 'summary':if(!provided||v==='only')show=false;else if(v==='never')summary=false;else if(v==='always')summary=true;else return err('unsupported --summary argument');break;}
 }}catch(e){if(e instanceof UsageError)return err(e.message,e.help);throw e;}
 if(!show&&!summary)return err('options --{raw,json,pairs} and --summary=only are mutually exclusive');
 const base=root+'/sys/devices/system/memory';let size:bigint;
 try{await io.stat(base);}catch(e){return err('cannot open /sys/devices/system/memory: '+errno(e));}
 try{const s=(await io.read(base+'/block_size_bytes')).trim();if(!/^[0-9a-f]+$/i.test(s))throw Error('EINVAL');size=BigInt('0x'+s);}catch{return err('This system does not support memory blocks');}
 if(outarg)columns=outarg.startsWith('+')?[...columns,...outarg.slice(1).toUpperCase().split(',')]:outarg.toUpperCase().split(',');
 for(const c of [...columns,...(split??[])])if(!allCols.includes(c))return err('unknown column: '+c);
 let dirs:string[];try{dirs=(await io.list(base)).filter(n=>/^memory\d+$/.test(n)).sort((a,b)=>Number(a.slice(6))-Number(b.slice(6)));}catch(e){return err('Failed to read '+base+': '+errno(e));}
 if(!dirs.length)return err('Failed to read '+base+': Success');
 type Block={index:bigint;count:bigint;state:string;removable:boolean;node:number|null;zones:string|null};
 const blocks:Block[]=[];let online=0n,offline=0n,haveNodes=false,haveZones=false;
 const read=async(p:string)=>{try{return (await io.read(p)).trim();}catch{return null;}};
 haveZones=(await read(base+'/memory0/valid_zones'))!==null;
 const rawBlocks:Block[]=[];
 for(const n of dirs){const p=base+'/'+n,state=await read(p+'/state'),removable=await read(p+'/removable')==='1';let node:number|null=null;try{const name=(await io.list(p)).find(x=>/^node\d+$/.test(x));if(name){node=Number(name.slice(4));haveNodes=true;}}catch{}const z=haveZones?await read(p+'/valid_zones'):null;rawBlocks.push({index:BigInt(n.slice(6)),count:1n,state:state==='online'||state==='offline'?state:state==='going-offline'?'on->off':'?',removable,node,zones:z===null?null:z.split(/ +/).join('/')});}
 const keys=split??columns;
 for(const b of rawBlocks){if(b.state==='online')online+=size;else offline+=size;const prev=blocks.at(-1);if(prev&&!all&&prev.index+prev.count===b.index&&(!keys.includes('STATE')||prev.state===b.state)&&(!keys.includes('REMOVABLE')||prev.removable===b.removable)&&(!keys.includes('NODE')||prev.node===b.node)&&(!keys.includes('ZONES')||prev.zones===b.zones))prev.count++;else blocks.push(b);}
 const fmt=(v:bigint)=>bytes?v:humanSize(v);
 const rows=blocks.map(b=>{const start=b.index*size,len=b.count*size;const addr=(v:bigint)=>'0x'+v.toString(16).padStart(16,'0');const cells:Record<string,Cell>={RANGE:addr(start)+'-'+addr(start+len-1n),SIZE:fmt(len),STATE:b.state,REMOVABLE:b.state==='online'?b.removable:json?false:null,BLOCK:b.count===1n?String(b.index):b.index+'-'+(b.index+b.count-1n),NODE:haveNodes?b.node??-1:null,ZONES:haveZones?b.zones:null};return columns.map(c=>cells[c]);});
 let stdout=show?table('memory',columns,rows,{raw,json,pairs,noheadings,right:allCols.slice(1)}):'';
 if(summary){if(show)stdout+='\n';for(const [label,v] of [['Memory block size:',size],['Total online memory:',online],['Total offline memory:',offline]] as const)stdout+=label.padEnd(32)+' '+String(fmt(v)).padStart(bytes?15:5)+'\n';}
 return ok(stdout);
}
