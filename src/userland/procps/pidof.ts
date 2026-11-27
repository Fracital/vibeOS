// procps-ng 4.0.4 src/pidof.c (GPL-2.0-or-later).
// Copyright (C) 2013-2023 Craig Small, 2016-2023 Jim Warner,
// 2015-2020 Jan Rybar, 2013 Jaromir Capik.
import type { CommandResult } from '../coreutils/common';
export interface PidofProcess {pid:number;cmd:string;argv:string[]}
export interface PidofIO {pid:number;ppid:number;euid:number;processes(threads:boolean):Promise<PidofProcess[]>;readlink(pid:number,name:'root'|'exe'):Promise<string>}
interface Options {single:boolean;scripts:boolean;root?:string;workers:boolean;threads:boolean;quiet:boolean;omitted:number[];separator:string}
function usage(status=0,message=''):CommandResult{
	const help=`
Usage:
 pidof [options] [program [...]]

Options:
 -s, --single-shot         return one PID only
 -c, --check-root          omit processes with different root
 -q,                       quiet mode, only set the exit code
 -w, --with-workers        show kernel workers too
 -x                        also find shells running the named scripts
 -o, --omit-pid <PID,...>  omit processes with PID
 -t, --lightweight         list threads too
 -S, --separator SEP       use SEP as separator put between PIDs
 -h, --help     display this help and exit
 -V, --version  output version information and exit

For more details see pidof(1).
`;
	return {status,stdout:status?'':help,stderr:status?message+help:message};
}
function is_omitted(pid:number,o:Options):boolean{return o.omitted.includes(pid);}
function get_basename(file:string):string{return file.slice(file.lastIndexOf('/')+1);}
async function pid_link(io:PidofIO,pid:number,name:'root'|'exe'):Promise<string>{try{return await io.readlink(pid,name);}catch{return '';}}
async function select_procs(program:string,o:Options,io:PidofIO):Promise<number[]>{
	const program_base=get_basename(program),procs:number[]=[];
	for(const p of await io.processes(o.threads)){
		if(o.root!==undefined&&await pid_link(io,p.pid,'root')!==o.root)continue;
		if(is_omitted(p.pid,o)||!p.argv.length&&!o.workers)continue;
		const cmd_arg0=(p.argv[0]??'').replace(/^-/,'');const cmd_arg0base=get_basename(cmd_arg0);
		const exe_link=await pid_link(io,p.pid,'exe'),exe_link_base=get_basename(exe_link);
		let match=program===cmd_arg0base||program_base===cmd_arg0||program===cmd_arg0||o.workers&&program===p.cmd||program===exe_link_base||program===exe_link;
		if(!match&&o.scripts&&p.argv.length>1){const arg1=p.argv[1],base=get_basename(arg1);match=!!p.cmd&&base.startsWith(p.cmd)&&(program===base||program_base===arg1||program===arg1);}
		if(!match&&cmd_arg0.includes(' '))match=program===p.cmd;
		if(match)procs.push(p.pid);
	}
	return procs;
}
function add_to_omit_list(arg:string,o:Options,io:PidofIO):string{
	let stderr='';
	for(const str of arg.split(/[,;:]/).filter(Boolean)){
		if(str==='%PPID')o.omitted.push(io.ppid);
		else if(/^\s*[+-]?\d+$/.test(str))o.omitted.push(Number(BigInt.asIntN(32,BigInt(str))));
		else stderr+=`pidof: illegal omit pid value (${str})!\n\n`;
	}
	return stderr;
}
const longopts:Record<string,string>={'check-root':'c','single-shot':'s','omit-pid':'o',separator:'S',quiet:'q','with-workers':'w',lightweight:'t',help:'h',version:'V'};
export async function main(argv:readonly string[],io:PidofIO,env:Record<string,string>={}):Promise<CommandResult>{
	const o:Options={single:false,scripts:false,workers:false,threads:false,quiet:false,omitted:[],separator:' '};const operands:string[]=[];let stderr='';
	const bad=(message:string)=>usage(1,stderr+'pidof: '+message+'\n');
	for(let i=0;i<argv.length;i++){
		const arg=argv[i];if(arg==='--'){operands.push(...argv.slice(i+1));break;}
		if(arg==='-'||!arg.startsWith('-')){operands.push(arg);if(env.POSIXLY_CORRECT!==undefined){operands.push(...argv.slice(i+1));break;}continue;}
		let options:string[],optarg:string|undefined,longName:string|undefined;
		if(arg.startsWith('--')){const eq=arg.indexOf('='),name=arg.slice(2,eq<0?undefined:eq),matches=Object.keys(longopts).filter(k=>k.startsWith(name));longName=matches.includes(name)?name:matches.length===1?matches[0]:undefined;if(!longName)return bad(matches.length?`option '${arg}' is ambiguous; possibilities: ${matches.map(k=>"'--"+k+"'").join(' ')}`:`unrecognized option '${arg}'`);options=[longopts[longName]];if(['o','S'].includes(options[0])){optarg=eq>=0?arg.slice(eq+1):argv[++i];if(optarg===undefined)return bad(`option '--${longName}' requires an argument`);}else if(eq>=0)return bad(`option '--${longName}' doesn't allow an argument`);}else options=[...arg.slice(1)];
		for(let j=0;j<options.length;j++){
			const c=options[j];if(!longName&&['o','S'].includes(c)){optarg=options.slice(j+1).join('')||argv[++i];options.length=j+1;if(optarg===undefined)return bad(`option requires an argument -- '${c}'`);}
			switch(c){case 'q':o.quiet=true;case 's':o.single=true;break;case 'o':stderr+=add_to_omit_list(optarg!,o,io);break;case 'x':o.scripts=true;break;case 'w':o.workers=true;break;case 'c':if(io.euid===0)o.root=await pid_link(io,io.pid,'root');break;case 't':o.threads=true;break;case 'S':o.separator=optarg!;break;case 'V':return {stdout:'pidof from procps-ng 4.0.4\n',stderr,status:0};case 'h':return usage(0,stderr);case '?':return usage(1,stderr);case 'n':case 'm':break;default:return bad(`invalid option -- '${c}'`);}
		}
	}
	let found=false;const out:number[]=[];
	for(const program of operands){if(!program)continue;const pids=await select_procs(program,o,io);if(!pids.length)continue;found=true;if(!o.quiet)out.push(...(o.single?[pids[pids.length-1]]:pids.reverse()));}
	return {stdout:found&&!o.quiet?out.join(o.separator)+'\n':'',stderr,status:found?0:1};
}
