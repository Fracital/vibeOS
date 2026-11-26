// procps-ng 4.0.4 src/vmstat.c (LGPL-2.1-or-later).
// Copyright (C) 2011-2023 Craig Small, 2012-2023 Jim Warner,
// 2011-2012 Sami Kerola, 2010 Jan Gorig, 2003 Fabian Frederick,
// 1998-2002 Albert Cahalan, 1994 Henry Ware.
import type { CommandResult } from '../coreutils/common';

export interface VmSample {
	cpu: readonly [bigint,bigint,bigint,bigint,bigint,bigint,bigint,bigint,bigint,bigint];
	running: bigint; blocked: bigint; interrupts: bigint; contextSwitches: bigint; boot: bigint; forks: bigint;
	mem: {total:bigint;used:bigint;active:bigint;inactive:bigint;free:bigint;buffers:bigint;cache:bigint;swapTotal:bigint;swapUsed:bigint;swapFree:bigint};
	pgpgin:bigint;pgpgout:bigint;pswpin:bigint;pswpout:bigint;uptime:number;pageKiB:bigint;
}
export interface VmDisk {name:string;disk:boolean;reads:bigint;readMerged:bigint;readSectors:bigint;readTime:bigint;writes:bigint;writeMerged:bigint;writeSectors:bigint;writeTime:bigint;io:bigint;ioTime:bigint;weightedTime:bigint}
export interface VmSlab {name:string;active:bigint;total:bigint;size:bigint;perSlab:bigint}
export interface VmstatIO {
	sample():Promise<VmSample>; forks():Promise<bigint>; disks():Promise<VmDisk[]>; slabs():Promise<VmSlab[]>;
	rows():number; timestamp():string; timezone():string; sleep(seconds:number):Promise<void>; write(text:string):Promise<void>;
	signal?:AbortSignal;
}
interface Options {mode:number;active:boolean;wide:boolean;noFirst:boolean;timestamp:boolean;delay:number;count:bigint;infinite:boolean;moreHeaders:boolean;unit:bigint;unitLabel:string;partition:string}
const DISK=1,SUM=2,SLAB=4,PART=8,DISKSUM=16;
const widths=[2,2,6,6,6,6,4,4,5,5,4,4,2,2,2,2,2,2],wideWidths=[4,4,12,12,12,12,4,4,5,5,4,4,3,3,3,3,3,3];
const fmt=(values:readonly (string|bigint|number)[],w:readonly number[])=>values.map((v,i)=>String(v).padStart(w[i])).join(' ');
const line=(n:bigint,label:string)=>String(n).padStart(13)+' '+label+'\n';
function usage(status=0,message=''):CommandResult{
	const help=`
Usage:
 vmstat [options] [delay [count]]

Options:
 -a, --active           active/inactive memory
 -f, --forks            number of forks since boot
 -m, --slabs            slabinfo
 -n, --one-header       do not redisplay header
 -s, --stats            event counter statistics
 -d, --disk             disk statistics
 -D, --disk-sum         summarize disk statistics
 -p, --partition <dev>  partition specific statistics
 -S, --unit <char>      define display unit
 -w, --wide             wide output
 -t, --timestamp        show timestamp
 -y, --no-first         skips first line of output

 -h, --help     display this help and exit
 -V, --version  output version information and exit

For more details see vmstat(8).
`;
	return {status,stdout:status?'':help,stderr:status?message+help:''};
}
function new_header(o:Options,io:VmstatIO):string{
	const header=o.wide?'--procs-- -----------------------memory---------------------- ---swap-- -----io---- -system-- ----------cpu----------':'procs -----------memory---------- ---swap-- -----io---- -system-- -------cpu-------';
	return header+(o.timestamp?' -----timestamp-----':'')+'\n'+fmt(['r','b','swpd','free',o.active?'inact':'buff',o.active?'active':'cache','si','so','bi','bo','in','cs','us','sy','id','wa','st','gu'],o.wide?wideWidths:widths)+(o.timestamp?' '+io.timezone().slice(0,19).padStart(19):'')+'\n';
}
function unitConvert(size:bigint,o:Options):bigint{return size*(o.mode===SLAB?1n:1024n)/o.unit;}
const u32=(n:bigint)=>BigInt.asUintN(32,n);
function sample_row(s:VmSample,prev:VmSample|undefined,o:Options,debt:{value:bigint}):bigint[]{
	const t=s.cpu.map((n,i)=>prev?n-prev.cpu[i]:n);
	let use=t[0]+t[1],sys=t[2]+t[5]+t[6],idl=t[3],iow=t[4],sto=t[7],gue=t[8]+t[9];
	if(prev){idl+=debt.value;debt.value=0n;if(idl<0n){debt.value=idl;idl=0n;}}
	let div=use+sys+idl+iow+sto;if(!div){div=1n;idl=1n;}
	use=use>=gue?use-gue:0n;
	const pct=(n:bigint)=>u32((100n*n+div/2n)/div);
	const m=s.mem,scale=(n:bigint)=>unitConvert(n,o);
	let rates:bigint[];
	if(prev){const d=BigInt(o.delay),half=d/2n;const rate=(n:bigint)=>u32((n+half)/d);
		rates=[rate(scale((s.pswpin-prev.pswpin)*s.pageKiB)),rate(scale((s.pswpout-prev.pswpout)*s.pageKiB)),rate(s.pgpgin-prev.pgpgin),rate(s.pgpgout-prev.pgpgout),rate(s.interrupts-prev.interrupts),rate(s.contextSwitches-prev.contextSwitches)];
	}else{const rate=(n:bigint)=>u32(BigInt(Math.trunc(Number(n)/(s.uptime||1))));rates=[rate(scale(s.pswpin*s.pageKiB)),rate(scale(s.pswpout*s.pageKiB)),rate(s.pgpgin),rate(s.pgpgout),rate(s.interrupts),u32(s.contextSwitches/div)];}
	return [s.running,s.blocked,scale(m.swapUsed),scale(m.free),scale(o.active?m.inactive:m.buffers),scale(o.active?m.active:m.cache),...rates,pct(use),pct(sys),pct(idl),pct(iow),pct(sto),pct(gue)];
}
async function new_format(o:Options,io:VmstatIO):Promise<void>{
	let prev=await io.sample();const debt={value:0n};const height=BigInt(io.rows()>3?io.rows()-3:22);
	await io.write(new_header(o,io));
	const row=async(s:VmSample,p?:VmSample)=>io.write(fmt(sample_row(s,p,o,debt),o.wide?wideWidths:widths)+(o.timestamp?' '+io.timestamp():'')+'\n');
	if(!o.noFirst)await row(prev);
	for(let i=1n;o.infinite||i<o.count+(o.noFirst?1n:0n);i++){
		if(io.signal?.aborted)return;await io.sleep(o.delay);if(io.signal?.aborted)return;
		if(o.moreHeaders&&i%height===0n)await io.write(new_header(o,io));
		const s=await io.sample();await row(s,prev);prev=s;
	}
}
function diskpartition_header(name:string):string{return name.padEnd(10)+' '+fmt(['reads'],[10])+'  '+fmt(['read sectors'],[16])+'  '+fmt(['writes'],[10])+'  '+fmt(['requested writes'],[16])+'\n';}
async function diskpartition_format(o:Options,io:VmstatIO):Promise<void>{
	let disks=await io.disks();if(!disks.some(d=>d.name===o.partition))throw Error('Disk/Partition '+o.partition+' not found');
	await io.write(diskpartition_header(o.partition));
	for(let i=0n;o.infinite||i<o.count;i++){
		const d=disks.find(d=>d.name===o.partition);if(!d)throw Error('Disk/Partition '+o.partition+' not found');
		await io.write([d.reads,d.readSectors,d.writes,d.writeSectors].map((x,j)=>String(x).padStart([21,16,10,16][j])).join('  ')+'\n');
		if(!o.infinite&&i+1n>=o.count||io.signal?.aborted)break;await io.sleep(o.delay);disks=await io.disks();
	}
}
const diskWidths=[6,6,7,7,6,6,7,7,6,6],diskWide=[9,9,11,11,9,9,11,11,7,7];
function diskheader(o:Options,io:VmstatIO):string{
	return (o.wide?'disk- -------------------reads------------------- -------------------writes------------------ ------IO-------':'disk- ------------reads------------ ------------writes----------- -----IO------')+(o.timestamp?' -----timestamp-----':'')+'\n'+'      '+fmt(['total','merged','sectors','ms','total','merged','sectors','ms','cur','sec'],o.wide?diskWide:diskWidths)+(o.timestamp?' '+io.timezone().slice(0,19).padStart(19):'')+'\n';
}
async function diskformat(o:Options,io:VmstatIO):Promise<void>{
	const height=io.rows()>3?io.rows()-3:22;if(!o.moreHeaders)await io.write(diskheader(o,io));
	for(let i=0n;o.infinite||i<o.count;i++){
		const disks=await io.disks();for(let j=0;j<disks.length;j++){const d=disks[j];if(!d.disk)continue;if(o.moreHeaders&&j%height===0)await io.write(diskheader(o,io));await io.write(d.name.padEnd(5)+' '+fmt([d.reads,d.readMerged,d.readSectors,d.readTime,d.writes,d.writeMerged,d.writeSectors,d.writeTime,d.io/1000n,d.ioTime/1000n],o.wide?diskWide:diskWidths)+(o.timestamp?' '+io.timestamp():'')+'\n');}
		if(!o.infinite&&i+1n>=o.count||io.signal?.aborted)break;await io.sleep(o.delay);
	}
}
function slabheader():string{return 'Cache'.padEnd(24)+' '+fmt(['Num','Total','Size','Pages'],[6,6,6,6])+'\n';}
async function slabformat(o:Options,io:VmstatIO):Promise<void>{
	const height=io.rows()>3?io.rows()-3:22;if(!o.moreHeaders)await io.write(slabheader());
	for(let i=0n;o.infinite||i<o.count;i++){
		const slabs=(await io.slabs()).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
		for(let j=0;j<slabs.length;j++){const s=slabs[j];if(o.moreHeaders&&j%height===0)await io.write(slabheader());await io.write(s.name.slice(0,24).padEnd(24)+' '+fmt([s.active,s.total,s.size,s.perSlab],[6,6,6,6])+'\n');}
		if(!o.infinite&&i+1n>=o.count||io.signal?.aborted)break;await io.sleep(o.delay);
	}
}
async function disksum_format(io:VmstatIO):Promise<void>{
	const disks=await io.disks(),d=disks.filter(d=>d.disk),sum=(f:(d:VmDisk)=>bigint)=>d.reduce((a,x)=>a+f(x),0n);
	await io.write(line(BigInt(d.length),'disks')+line(BigInt(disks.length-d.length),'partitions')+line(sum(d=>d.reads),'total reads')+line(sum(d=>d.readMerged),'merged reads')+line(sum(d=>d.readSectors),'read sectors')+line(sum(d=>d.readTime),'milli reading')+line(sum(d=>d.writes),'writes')+line(sum(d=>d.writeMerged),'merged writes')+line(sum(d=>d.writeSectors),'written sectors')+line(sum(d=>d.writeTime),'milli writing')+line(sum(d=>d.io/1000n),'inprogress IO')+line(sum(d=>d.ioTime/1000n),'milli spent IO')+line(sum(d=>d.weightedTime/1000n),'milli weighted IO'));
}
async function sum_format(o:Options,io:VmstatIO):Promise<void>{
	const s=await io.sample(),m=s.mem;
	const mem=[m.total,m.used,m.active,m.inactive,m.free,m.buffers,m.cache,m.swapTotal,m.swapUsed,m.swapFree];
	const labels=['total memory','used memory','active memory','inactive memory','free memory','buffer memory','swap cache','total swap','used swap','free swap'];
	let text=mem.map((n,i)=>line(unitConvert(n,o),o.unitLabel+' '+labels[i])).join('');
	const cpuLabels=['non-nice user','nice user','system','idle','IO-wait','IRQ','softirq','stolen','non-nice guest','nice guest'];
	text+=s.cpu.map((n,i)=>line(n,cpuLabels[i]+' cpu ticks')).join('');
	text+=line(s.pgpgin,'K paged in')+line(s.pgpgout,'K paged out')+line(s.pswpin,'pages swapped in')+line(s.pswpout,'pages swapped out')+line(s.interrupts,'interrupts')+line(s.contextSwitches,'CPU context switches')+line(s.boot,'boot time')+line(s.forks,'forks');await io.write(text);
}
async function fork_format(io:VmstatIO):Promise<void>{await io.write(line(await io.forks(),'forks'));}
const longopts:Record<string,string>={active:'a',forks:'f',slabs:'m','one-header':'n',stats:'s',disk:'d','disk-sum':'D',partition:'p',unit:'S',wide:'w',timestamp:'t',help:'h',version:'V','no-first':'y'};
export async function main(argv:readonly string[],io:VmstatIO,env:Record<string,string>={}):Promise<CommandResult>{
	const o:Options={mode:0,active:false,wide:false,noFirst:false,timestamp:false,delay:1,count:1n,infinite:false,moreHeaders:true,unit:1024n,unitLabel:'K',partition:''};
	const error=(s:string):CommandResult=>({stdout:'',stderr:'vmstat: '+s+'\n',status:1});const bad=(s:string)=>usage(1,'vmstat: '+s+'\n');const ok:CommandResult={stdout:'',stderr:'',status:0};
	const operands:string[]=[];
	try{
		for(let i=0;i<argv.length;i++){
			const arg=argv[i];if(arg==='--'){operands.push(...argv.slice(i+1));break;}if(arg==='-'||!arg.startsWith('-')){operands.push(arg);if(env.POSIXLY_CORRECT!==undefined){operands.push(...argv.slice(i+1));break;}continue;}
			let options:string[],optarg:string|undefined,longName:string|undefined;
			if(arg.startsWith('--')){const eq=arg.indexOf('='),name=arg.slice(2,eq<0?undefined:eq),matches=Object.keys(longopts).filter(k=>k.startsWith(name));longName=matches.includes(name)?name:matches.length===1?matches[0]:undefined;if(!longName)return bad(matches.length?`option '${arg}' is ambiguous; possibilities: ${matches.map(k=>"'--"+k+"'").join(' ')}`:`unrecognized option '${arg}'`);options=[longopts[longName]];if(['p','S'].includes(options[0])){optarg=eq>=0?arg.slice(eq+1):argv[++i];if(optarg===undefined)return bad(`option '--${longName}' requires an argument`);}else if(eq>=0)return bad(`option '--${longName}' doesn't allow an argument`);}else options=[...arg.slice(1)];
			for(let j=0;j<options.length;j++){
				const c=options[j];if(!longName&&['p','S'].includes(c)){optarg=options.slice(j+1).join('')||argv[++i];options.length=j+1;if(optarg===undefined)return bad(`option requires an argument -- '${c}'`);}
				switch(c){case 'V':return {...ok,stdout:'vmstat from procps-ng 4.0.4\n'};case 'h':return usage();case 'd':o.mode|=DISK;break;case 'a':o.active=true;break;case 'f':await fork_format(io);return ok;case 'm':o.mode|=SLAB;break;case 'D':o.mode|=DISKSUM;break;case 'n':o.moreHeaders=false;break;case 'p':o.mode|=PART;o.partition=optarg!.replace(/^\/dev\//,'');break;case 'S':{const unit=({b:1n,B:1n,k:1000n,K:1024n,m:1000000n,M:1048576n} as Record<string,bigint>)[optarg![0]];if(!unit)return error('-S requires k, K, m or M (default is KiB)');o.unit=unit;o.unitLabel=optarg![0];break;}case 's':o.mode|=SUM;break;case 'w':o.wide=true;break;case 't':o.timestamp=true;break;case 'y':o.noFirst=true;break;default:return bad(`invalid option -- '${c}'`);}
			}
		}
		const parse=(s:string)=>{if(!/^\s*[+-]?\d+$/.test(s))throw Error(`failed to parse argument: '${s}'`);const n=BigInt(s);if(n<-(1n<<63n)||n>(1n<<63n)-1n)throw Error(`failed to parse argument: '${s}': Numerical result out of range`);return n;};
		if(operands.length){const n=parse(operands[0]);if(n<1n)return error('delay must be positive integer');if(n>4294967295n)return error('too large delay value');o.delay=Number(n);o.infinite=true;}
		if(operands.length>1){o.count=BigInt.asUintN(64,parse(operands[1]));o.infinite=false;}
		if(operands.length>2)return usage(1);
		switch(o.mode){case 0:await new_format(o,io);break;case SUM:await sum_format(o,io);break;case DISK:await diskformat(o,io);break;case PART:await diskpartition_format(o,io);break;case SLAB:await slabformat(o,io);break;case DISKSUM:await disksum_format(io);break;default:return usage(1);}
		return ok;
	}catch(e){return error(String((e as Error).message??e));}
}
