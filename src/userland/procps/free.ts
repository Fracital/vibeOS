// procps-ng 4.0.4 src/free.c (GPL-2.0-or-later), library/meminfo.c.
// Copyright (C) 2011-2023 Jim Warner, 2012-2023 Craig Small,
// 2011-2012 Sami Kerola, 2004 Albert Cahalan, 2002-2003 Robert Love,
// 1992 Brian Edmonds and Rafal Maszkowski.
import type { CommandResult } from '../coreutils/common';
export interface FreeIO { meminfo(fields?: readonly string[]): Promise<string>; sleep(microseconds: number): Promise<void>; write(text: string): Promise<void> }
interface Arguments { exponent: number; repeat_interval: number; repeat_counter: number }
const FREE_HUMANREADABLE=1<<1, FREE_LOHI=1<<2, FREE_WIDE=1<<3, FREE_TOTAL=1<<4, FREE_SI=1<<5, FREE_REPEAT=1<<6, FREE_REPEATCOUNT=1<<7, FREE_COMMITTED=1<<8, FREE_LINE=1<<9;
function usage(status=0, message=''):CommandResult{
	const help=`
Usage:
 free [options]

Options:
 -b, --bytes         show output in bytes
     --kilo          show output in kilobytes
     --mega          show output in megabytes
     --giga          show output in gigabytes
     --tera          show output in terabytes
     --peta          show output in petabytes
 -k, --kibi          show output in kibibytes
 -m, --mebi          show output in mebibytes
 -g, --gibi          show output in gibibytes
     --tebi          show output in tebibytes
     --pebi          show output in pebibytes
 -h, --human         show human-readable output
     --si            use powers of 1000 not 1024
 -l, --lohi          show detailed low and high memory statistics
 -L, --line          show output on a single line
 -t, --total         show total for RAM + swap
 -v, --committed     show committed memory and commit limit
 -s N, --seconds N   repeat printing every N seconds
 -c N, --count N     repeat printing N times, then exit
 -w, --wide          wide output

     --help     display this help and exit
 -V, --version  output version information and exit

For more details see free(1).
`;
	return {status,stdout:status?'':help,stderr:status?message+help:''};
}
function power(base:number,exponent:number):number{return exponent===0?1:base*power(base,exponent-1);}
function scale_size(size:bigint,flags:number,args:Arguments):string{
	const base=flags&FREE_SI?1000:1024;
	// C converts unsigned KiB to signed long long bytes (including negative Comm free).
	const bytes=BigInt.asIntN(64,size*1024n);
	if(!(flags&FREE_HUMANREADABLE)){
		if(args.exponent===0)return String(bytes/BigInt(base));
		if(args.exponent===1)return String(bytes);
		return String(bytes/BigInt(power(base,args.exponent-1)));
	}
	let buf=bytes+'B';if(buf.length<=4)return buf;
	for(const [i,unit] of [...'KMGTP'].entries()){
		const suffix=unit+(flags&FREE_SI?'':'i');const limit=flags&FREE_SI?4:5;
		const scaled=Math.fround(Number(bytes)/power(base,i+1));
		// C printf rounds exact halfway cases to even.
		const a=Math.abs(scaled)*10, f=Math.floor(a);const rounded=a-f===0.5?f+(f%2):Math.round(a);
		buf=(scaled<0?'-':'')+Math.floor(rounded/10)+'.'+rounded%10+suffix;
		if(buf.length<=limit)return buf;
		buf=String(bytes/BigInt(power(base,i+1)))+suffix;if(buf.length<=limit)return buf;
	}
	return buf;
}
function check_unit_set(unit_set:boolean):boolean{return !unit_set;}
const print_head_col=(s:string)=>s.padEnd(9);
// library/meminfo.c meminfo_read: derive precisely the fields used by free.
function meminfo_read(text:string):Record<string,bigint>{
	const m:Record<string,bigint>=Object.create(null);
	for(const line of text.split('\n')){const match=/^([^:]+):\s*(\d+)/.exec(line);if(match)m[match[1]]=BigInt(match[2]);}
	for(const field of ['MemTotal','MemFree','MemAvailable','Cached','SReclaimable','Shmem','Buffers','SwapTotal','SwapFree','HighFree','HighTotal','LowFree','LowTotal','CommitLimit','Committed_AS'])m[field]??=0n;
	if(!m.MemAvailable||m.MemAvailable>m.MemTotal)m.MemAvailable=m.MemFree;
	m.derived_mem_cached=m.Cached+m.SReclaimable;
	m.derived_mem_used=m.MemTotal-m.MemAvailable;if(m.derived_mem_used<0n)m.derived_mem_used=m.MemTotal-m.MemFree;
	m.derived_mem_hi_used=m.HighFree<m.HighTotal?m.HighTotal-m.HighFree:0n;
	if(!m.LowTotal){m.LowTotal=m.MemTotal;m.LowFree=m.MemFree;}
	m.derived_mem_lo_used=m.LowFree<m.LowTotal?m.LowTotal-m.LowFree:0n;
	m.derived_swap_used=m.SwapFree<m.SwapTotal?m.SwapTotal-m.SwapFree:0n;
	return m;
}
function print_meminfo(m:Record<string,bigint>,flags:number,args:Arguments):string{
	const scale=(n:bigint)=>scale_size(n,flags,args).padStart(11);
	if(flags&FREE_LINE){return 'SwapUse '+scale(m.derived_swap_used)+' CachUse '+scale(m.Buffers+m.derived_mem_cached)+'  MemUse '+scale(m.derived_mem_used)+' MemFree '+scale(m.MemFree)+' '+(!(flags&FREE_REPEAT)||args.repeat_counter===1?'\n':'');}
	let output=flags&FREE_WIDE?'               total        used        free      shared     buffers       cache   available\n':'               total        used        free      shared  buff/cache   available\n';
	const row=(label:string,values:bigint[])=>print_head_col(label)+values.map(scale).join(' ')+'\n';
	output+=row('Mem:',[m.MemTotal,m.derived_mem_used,m.MemFree,m.Shmem,...(flags&FREE_WIDE?[m.Buffers,m.derived_mem_cached]:[m.Buffers+m.derived_mem_cached]),m.MemAvailable]);
	if(flags&FREE_LOHI){output+=row('Low:',[m.LowTotal,m.derived_mem_lo_used,m.LowFree]);output+=row('High:',[m.HighTotal,m.derived_mem_hi_used,m.HighFree]);}
	output+=row('Swap:',[m.SwapTotal,m.derived_swap_used,m.SwapFree]);
	if(flags&FREE_TOTAL)output+=row('Total:',[m.MemTotal+m.SwapTotal,m.derived_mem_used+m.derived_swap_used,m.MemFree+m.SwapFree]);
	if(flags&FREE_COMMITTED)output+=row('Comm:',[m.CommitLimit,m.Committed_AS,m.CommitLimit-m.Committed_AS]);
	return output;
}
const longopts:Record<string,string>={bytes:'b',kilo:'kilo',mega:'mega',giga:'giga',tera:'tera',peta:'peta',kibi:'k',mebi:'m',gibi:'g',tebi:'tebi',pebi:'pebi',human:'h',si:'si',lohi:'l',line:'L',total:'t',committed:'v',seconds:'s',count:'c',wide:'w',help:'help',version:'V'};
export async function main(argv:readonly string[],io:FreeIO,env:Record<string,string>={}):Promise<CommandResult>{
	let flags=0,unit_set=false;
	const args:Arguments={exponent:0,repeat_interval:1000000,repeat_counter:0};const operands:string[]=[];
	const error=(text:string,showUsage=false):CommandResult=>showUsage?usage(1,'free: '+text+'\n'):{status:1,stdout:'',stderr:'free: '+text+'\n'};
	for(let i=0;i<argv.length;i++){
		const arg=argv[i];if(arg==='--'){operands.push(...argv.slice(i+1));break;}
		if(!arg.startsWith('-')||arg==='-'){operands.push(arg);if(env.POSIXLY_CORRECT!==undefined){operands.push(...argv.slice(i+1));break;}continue;}
		let options:string[],optarg:string|undefined,longName:string|undefined;
		if(arg.startsWith('--')){
			const eq=arg.indexOf('=');const name=arg.slice(2,eq<0?undefined:eq);const matches=Object.keys(longopts).filter(k=>k.startsWith(name));
			if(!Object.hasOwn(longopts,name)&&!matches.length)return error("unrecognized option '"+arg+"'",true);
			if(!Object.hasOwn(longopts,name)&&matches.length>1)return error("option '"+arg+"' is ambiguous; possibilities: "+matches.map(k=>"'--"+k+"'").join(' '),true);
			longName=Object.hasOwn(longopts,name)?name:matches[0];options=[longopts[longName]];
			if(['s','c'].includes(options[0])){optarg=eq>=0?arg.slice(eq+1):argv[++i];if(optarg===undefined)return error("option '--"+longName+"' requires an argument",true);}
			else if(eq>=0)return error("option '--"+longName+"' doesn't allow an argument",true);
		}else options=[...arg.slice(1)];
		for(let j=0;j<options.length;j++){
			const c=options[j];if(!longName&&['s','c'].includes(c)){optarg=options.slice(j+1).join('')||argv[++i];options.length=j+1;if(optarg===undefined)return error("option requires an argument -- '"+c+"'",true);}
			const units:Record<string,number>={b:1,k:2,m:3,g:4,tebi:5,pebi:6,kilo:2,mega:3,giga:4,tera:5,peta:6};
			if(Object.hasOwn(units,c)){if(!check_unit_set(unit_set))return error("Multiple unit options don't make sense.");unit_set=true;args.exponent=units[c];if(['kilo','mega','giga','tera','peta'].includes(c))flags|=FREE_SI;continue;}
			switch(c){
			case 'h':flags|=FREE_HUMANREADABLE;break;case 'si':flags|=FREE_SI;break;case 'l':flags|=FREE_LOHI;break;case 'L':flags|=FREE_LINE;break;case 't':flags|=FREE_TOTAL;break;case 'v':flags|=FREE_COMMITTED;break;
			case 's':{flags|=FREE_REPEAT;const n=optarg!.trimStart();if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(n))return error("seconds argument failed: '"+optarg+"': Invalid argument");args.repeat_interval=Math.fround(1000000*Number(n));if(args.repeat_interval<1)return error('seconds argument `'+optarg+"' is not positive number");break;}
			case 'c':{flags|=FREE_REPEAT|FREE_REPEATCOUNT;const n=optarg!.trimStart();if(!/^[+-]?\d+$/.test(n))return error("failed to parse count argument: '"+optarg+"'");const v=Number(n);if(v<1||v>2147483647)return error("failed to parse count argument: '"+optarg+"': Numerical result out of range");args.repeat_counter=v;break;}
			case 'w':flags|=FREE_WIDE;break;case 'help':return usage();case 'V':return {status:0,stdout:'free from procps-ng 4.0.4\n',stderr:''};default:return error("invalid option -- '"+c+"'",true);
			}
		}
	}
	if(operands.length)return usage(1);
	const required=[...(flags&FREE_LOHI?['HighFree','HighTotal','LowFree','LowTotal']:[]),...(flags&FREE_COMMITTED?['CommitLimit','Committed_AS']:[])];
	let text:string;try{text=await io.meminfo(required);}catch(e){return error((e as {code?:string}).code==='ENOENT'?'Memory information file /proc/meminfo does not exist':'Unable to create meminfo structure');}
	for(;;){
		await io.write(print_meminfo(meminfo_read(text),flags,args));
		if(flags&FREE_REPEATCOUNT&&--args.repeat_counter<1)break;
		if(!(flags&FREE_REPEAT))break;
		await io.write('\n');await io.sleep(args.repeat_interval);text=await io.meminfo(required);
	}
	return {status:0,stdout:'',stderr:''};
}
