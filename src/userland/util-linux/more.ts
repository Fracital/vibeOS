/*
 * Copyright (C) 1980 The Regents of the University of California.
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms are permitted
 * provided that the above copyright notice and this paragraph are
 * duplicated in all such forms and that any documentation,
 * advertising materials, and other materials related to such
 * distribution and use acknowledge that the software was developed
 * by the University of California, Berkeley.  The name of the
 * University may not be used to endorse or promote products derived
 * from this software without specific prior written permission.
 * THIS SOFTWARE IS PROVIDED ``AS IS'' AND WITHOUT ANY EXPRESS OR
 * IMPLIED WARRANTIES, INCLUDING, WITHOUT LIMITATION, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE.
 */

// util-linux 2.41.5 text-utils/more.c, Eric Shienbrood, UC Berkeley.
// Noninteractive branch only; interactive terminfo and signal handling pending.
import type { CommandResult } from '../coreutils/common';
export interface MoreOptions {files:string[];lines:number;nextJump:number;nextSearch?:string;silent:boolean;logical:boolean;noPause:boolean;noScroll:boolean;clearLineEnds:boolean;squeeze:boolean;exitOnEof:boolean}
export interface MoreFile {size:bigint;directory:boolean;read(size:number):Promise<Uint8Array>;seek(position:bigint):Promise<void>;close():Promise<void>}
export interface MoreIO {stdinTty:boolean;stdoutTty:boolean;stdin:MoreFile;open(path:string):Promise<MoreFile>;write(data:string|Uint8Array):Promise<void>;binary?(file:MoreFile):Promise<boolean>}
function usage(program:string):CommandResult{return {status:0,stderr:'',stdout:`
Usage:
 ${program} [options] <file>...

Display the contents of a file in a terminal.

Options:
 -d, --silent          display help instead of ringing bell
 -f, --logical         count logical rather than screen lines
 -l, --no-pause        suppress pause after form feed
 -c, --print-over      do not scroll, display text and clean line ends
 -p, --clean-print     do not scroll, clean screen and display text
 -e, --exit-on-eof     exit on end-of-file
 -s, --squeeze         squeeze multiple blank lines into one
 -u, --plain           suppress underlining and bold
 -n, --lines <number>  the number of lines per screenful
 -<number>             same as --lines
 +<number>             display file beginning from line number
 +/<pattern>           display file beginning from pattern match

 -h, --help            display this help
 -V, --version         display version

For more details see more(1).
`};}
const longopts:Record<string,string>={silent:'d',logical:'f','no-pause':'l','print-over':'c','clean-print':'p','exit-on-eof':'e',squeeze:'s',plain:'u',lines:'n',version:'V',help:'h'};
function argscan(o:MoreOptions,input:readonly string[],program:string,invocation:string,env:Record<string,string>):CommandResult|undefined{
	const argv=[...input],operands:string[]=[];
	const error=(s:string,help=false):CommandResult=>({status:1,stdout:'',stderr:s+'\n'+(help?`Try '${program} --help' for more information.\n`:'')});
	const parse=(value:string,label:string,min:bigint,max:bigint):bigint|CommandResult=>{
		if(!/^\s*[+-]?\d+$/.test(value))return error(`${program}: ${label}: '${value}'`);
		const n=BigInt(value);if(n<min||n>max)return error(`${program}: ${label}: '${value}': Numerical result out of range`);return n;
	};
	// The numeric and +args scan occurs before getopt, even after --.
	for(let i=0;i<argv.length;i++){
		const arg=argv[i];let move=false;
		if(/^-[0-9]+$/.test(arg)){const n=parse(arg,'failed to parse number',-32768n,32767n);if(typeof n!=='bigint')return n;o.lines=Math.abs(Number(n));move=true;}
		else if(/^\+[0-9]+$/.test(arg)){const n=parse(arg,'failed to parse number',-2147483648n,2147483647n);if(typeof n!=='bigint')return n;o.nextJump=Number(n)-1;move=true;}
		else if(arg.startsWith('+/')){o.nextSearch=arg.slice(2);move=true;}
		if(move)argv.splice(i--,1);
	}
	for(let i=0;i<argv.length;i++){
		const arg=argv[i];if(arg==='--'){operands.push(...argv.slice(i+1));break;}if(arg==='-'||!arg.startsWith('-')){operands.push(arg);if(env.POSIXLY_CORRECT!==undefined){operands.push(...argv.slice(i+1));break;}continue;}
		let options:string[],optarg:string|undefined,longName:string|undefined;
		const bad=(s:string)=>error(invocation+': '+s,true);
		if(arg.startsWith('--')){const eq=arg.indexOf('='),name=arg.slice(2,eq<0?undefined:eq),matches=Object.keys(longopts).filter(k=>k.startsWith(name));longName=matches.includes(name)?name:matches.length===1?matches[0]:undefined;if(!longName)return bad(matches.length?`option '${arg}' is ambiguous; possibilities: ${matches.map(k=>"'--"+k+"'").join(' ')}`:`unrecognized option '${arg}'`);options=[longopts[longName]];if(options[0]==='n'){optarg=eq>=0?arg.slice(eq+1):argv[++i];if(optarg===undefined)return bad(`option '--${longName}' requires an argument`);}else if(eq>=0)return bad(`option '--${longName}' doesn't allow an argument`);}else options=[...arg.slice(1)];
		for(let j=0;j<options.length;j++){
			const c=options[j];if(!longName&&c==='n'){optarg=options.slice(j+1).join('')||argv[++i];options.length=j+1;if(optarg===undefined)return bad(`option requires an argument -- '${c}'`);}
			switch(c){case 'd':o.silent=true;break;case 'l':o.noPause=true;break;case 'f':o.logical=true;break;case 'p':o.noScroll=true;break;case 'c':o.clearLineEnds=true;break;case 's':o.squeeze=true;break;case 'u':break;case 'n':{const n=parse(optarg!,'argument error',0n,65535n);if(typeof n!=='bigint')return n;o.lines=Number(n);break;}case 'e':o.exitOnEof=true;break;case 'V':return {stdout:program+' from util-linux 2.41.5\n',stderr:'',status:0};case 'h':return usage(program);default:return bad(`invalid option -- '${c}'`);}
		}
	}
	o.files=operands;
}
export function parse_main(argv:readonly string[],env:Record<string,string>={},program='more'):MoreOptions|CommandResult{
	const o:MoreOptions={files:[],lines:0,nextJump:0,silent:false,logical:false,noPause:false,noScroll:program==='page',clearLineEnds:false,squeeze:false,exitOnEof:env.POSIXLY_CORRECT===undefined};
	if(env.MORE!==undefined){const r=argscan(o,env.MORE.split(/[ \n\t]+/).filter(Boolean),program,'MORE environment variable',env);if(r)return r;}
	const r=argscan(o,argv,program,program,env);return r??o;
}
// The upstream no-libmagic branch checks signed char magic words.
async function check_magic(file:MoreFile,io:MoreIO):Promise<boolean>{
	if(io.binary)return io.binary(file);
	try{await file.seek(0n);}catch{return false;}
	const bytes=await file.read(2);const signed=(x:number)=>x<128?x:x-256;
	const result=bytes.length===2&&[0o407,0o410,0o413,0o405,0o411,0o177545,0x457f].includes(signed(bytes[0])+(signed(bytes[1])<<8));
	await file.seek(0n);return result;
}
async function copy_file(file:MoreFile,io:MoreIO):Promise<void>{for(;;){const bytes=await file.read(8192);if(!bytes.length)return;await io.write(bytes);}}
async function skip_lines(file:MoreFile,n:number):Promise<void>{let position=0n;while(n>0){const buf=await file.read(1);if(!buf.length)return;position++;if(buf[0]===10)n--;}}
const reason=(e:unknown)=>({ENOENT:'No such file or directory',EACCES:'Permission denied',ENOTDIR:'Not a directory',EIO:'Input/output error'}[(e as {code?:string})?.code??'']??String((e as Error).message??e));
// Noninteractive main and display_file. The terminal branch is explicitly
// unavailable until the common fd2 PTY input/terminfo/BRE providers land.
export async function main(argv:readonly string[],io:MoreIO,env:Record<string,string>={},program='more'):Promise<CommandResult>{
	const o=parse_main(argv,env,program);if('status' in o)return o;
	if(io.stdoutTty)return {stdout:'',stderr:program+': interactive provider unavailable\n',status:1};
	if(io.stdinTty&&!o.files.length)return {stdout:'',stderr:program+`: bad usage\nTry '${program} --help' for more information.\n`,status:1};
	let banner=o.files.length>1,first=true,stderr='';
	if(!io.stdinTty){await copy_file(io.stdin,io);banner=true;first=false;}
	for(const path of o.files){
		let f:MoreFile;try{f=await io.open(path);}catch(e){stderr+=`${program}: cannot open ${path}: ${reason(e)}\n`;first=false;continue;}
		try{
			if(f.directory){await io.write(`\n*** ${path}: directory ***\n\n`);continue;}
			if(f.size>0n&&await check_magic(f,io)){await io.write(`\n******** ${path}: Not a text file ********\n\n`);continue;}
			if(first&&o.nextJump>0)await skip_lines(f,o.nextJump);
			if(first&&o.nextSearch!==undefined)return {stdout:'',stderr:stderr+program+': startup BRE search provider unavailable\n',status:1};
			if(banner)await io.write('::::::::::::::\n'+path+'\n::::::::::::::\n');
			await copy_file(f,io);
		}finally{first=false;await f.close();}
	}
	return {stdout:'',stderr,status:0};
}
