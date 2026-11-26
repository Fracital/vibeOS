// procps-ng 4.0.4 src/uptime.c and library/uptime.c (LGPL-2.1-or-later).
// Copyright (C) 2002-2023 Craig Small, 2015-2023 Jim Warner,
// 2011-2012 Sami Kerola, 1998-2003 Albert Cahalan,
// 1992-1998 Michael K. Johnson, 1993 J. Cowley, Larry Greenfield.
import type { CommandResult } from '../coreutils/common';
export interface UptimeIO {
	uptime(): Promise<string>;
	users(): Promise<number>;
	loadavg(): Promise<[number,number,number]>;
	now(): number; // seconds since the epoch
	localtime(seconds: number): {year:number;month:number;day:number;hour:number;minute:number;second:number};
}
const pad=(n:number,width=2)=>String(n).padStart(width,'0');
const clock=(tm:ReturnType<UptimeIO['localtime']>)=>pad(tm.hour)+':'+pad(tm.minute)+':'+pad(tm.second);
async function count_users(io:UptimeIO):Promise<number>{return io.users();}
async function procps_uptime(io:UptimeIO):Promise<[number,number]>{
	const fields=(await io.uptime()).trim().split(/\s+/);const up=Number(fields[0]),idle=Number(fields[1]);
	if(fields.length<2||!Number.isFinite(up)||!Number.isFinite(idle))throw Error('Numerical result out of range');
	return [up,idle];
}
async function procps_uptime_sprint(io:UptimeIO):Promise<string>{
	const realtime=io.localtime(Math.floor(io.now()));
	const [uptime_secs]=await procps_uptime(io);
	const updays=Math.trunc(uptime_secs/86400),uphours=Math.trunc(uptime_secs/3600)%24,upminutes=Math.trunc(uptime_secs/60)%60;
	let str=' '+clock(realtime)+' up ';
	if(updays)str+=updays+' '+(updays>1?'days':'day')+', ';
	str+=uphours?String(uphours).padStart(2)+':'+pad(upminutes)+', ':upminutes+' min, ';
	const users=await count_users(io),[av1,av5,av15]=await io.loadavg();
	str+=users<0?' ? ':String(users).padStart(2)+' ';
	return str+(users>1?'users':'user')+',  load average: '+[av1,av5,av15].map(n=>n.toFixed(2)).join(', ');
}
async function procps_uptime_sprint_short(io:UptimeIO):Promise<string>{
	let [uptime_secs]=await procps_uptime(io);const parts:string[]=[];
	for(const [unit,seconds] of [['decade',315360000],['year',31536000],['week',604800],['day',86400],['hour',3600],['minute',60]] as const){
		let n=0;if(uptime_secs>seconds){n=Math.trunc(uptime_secs/seconds);uptime_secs-=n*seconds;}
		if(n||unit==='minute'&&uptime_secs<60)parts.push(n+' '+unit+(n===1?'':'s'));
	}
	return 'up '+parts.join(', ');
}
async function print_uptime_since(io:UptimeIO):Promise<string>{
	const now=io.now(),[up]=await procps_uptime(io);
	const tm=io.localtime(Math.trunc(now-up));
	return pad(tm.year,4)+'-'+pad(tm.month)+'-'+pad(tm.day)+' '+clock(tm);
}
function usage(status=0,message=''):CommandResult{
	const help=`
Usage:
 uptime [options]

Options:
 -p, --pretty   show uptime in pretty format
 -h, --help     display this help and exit
 -s, --since    system up since
 -V, --version  output version information and exit

For more details see uptime(1).
`;
	return {status,stdout:status?'':help,stderr:status?message+help:''};
}
const longopts:Record<string,string>={pretty:'p',help:'h',since:'s',version:'V'};
export async function main(argv:readonly string[],io:UptimeIO,env:Record<string,string>={}):Promise<CommandResult>{
	let p=false;const operands:string[]=[];
	const error=(text:string)=>usage(1,'uptime: '+text+'\n');
	const output=async(fn:()=>Promise<string>):Promise<CommandResult>=>{try{return {status:0,stdout:await fn()+'\n',stderr:''};}catch(e){return {status:1,stdout:'',stderr:'uptime: Cannot get system uptime: '+String((e as Error).message??e)+'\n'};}};
	for(let i=0;i<argv.length;i++){
		const arg=argv[i];if(arg==='--'){operands.push(...argv.slice(i+1));break;}
		if(!arg.startsWith('-')||arg==='-'){operands.push(arg);if(env.POSIXLY_CORRECT!==undefined){operands.push(...argv.slice(i+1));break;}continue;}
		let options:string[];
		if(arg.startsWith('--')){
			const eq=arg.indexOf('=');const name=arg.slice(2,eq<0?undefined:eq);const matches=Object.keys(longopts).filter(k=>k.startsWith(name));
			if(!Object.hasOwn(longopts,name)&&!matches.length)return error("unrecognized option '"+arg+"'");
			const longName=Object.hasOwn(longopts,name)?name:matches[0];options=[longopts[longName]];
			if(eq>=0)return error("option '--"+longName+"' doesn't allow an argument");
		}else options=[...arg.slice(1)];
		for(const c of options)switch(c){
		case 'p':p=true;break;case 'h':return usage();case 's':return output(()=>print_uptime_since(io));case 'V':return {status:0,stdout:'uptime from procps-ng 4.0.4\n',stderr:''};default:return error("invalid option -- '"+c+"'");
		}
	}
	if(operands.length)return usage(1);
	return output(()=>p?procps_uptime_sprint_short(io):procps_uptime_sprint(io));
}
