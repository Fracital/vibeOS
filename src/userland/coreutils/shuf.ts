// GNU coreutils 9.7 src/shuf.c (GPL-3.0-or-later).
// Copyright (C) 2006-2025 Free Software Foundation, Inc. Written by Paul Eggert.
import { ancillary, version, quote, reasons, type CommandResult } from './common';
import { RandintSource, type RandRead } from './randint';
import { randperm_bound, randperm_new } from './randperm';
const SIZE_MAX=0xffffffffffffffffn, IDX_MAX=0x7fffffffffffffffn;
const RESERVOIR_MIN_INPUT=8192n*1024n;
const encode=new TextEncoder();
const q=(s:string)=>quote(s)===s?"'"+s+"'":quote(s);
const reason=(e:unknown)=>reasons[(e as {code?:string})?.code??'']??String((e as Error)?.message??e);
export interface ShufInput { read(size:number):Promise<Uint8Array>; size?:bigint; close():Promise<void> }
export interface ShufOutput { write(bytes:Uint8Array):Promise<void>; close():Promise<void> }
export interface ShufRandom { read:RandRead; close():Promise<void> }
export interface ShufIO {
	input(path?:string):Promise<ShufInput>;
	random(path:string|undefined,bound:bigint):Promise<ShufRandom>;
	output(path?:string):Promise<ShufOutput>;
}
function usage(status:number,message=''):CommandResult{
	if(status)return {stdout:'',stderr:message+"Try 'shuf --help' for more information.\n",status};
	return {status:0,stderr:'',stdout:`Usage: shuf [OPTION]... [FILE]
  or:  shuf -e [OPTION]... [ARG]...
  or:  shuf -i LO-HI [OPTION]...
Write a random permutation of the input lines to standard output.

With no FILE, or when FILE is -, read standard input.

Mandatory arguments to long options are mandatory for short options too.
  -e, --echo                treat each ARG as an input line
  -i, --input-range=LO-HI   treat each number LO through HI as an input line
  -n, --head-count=COUNT    output at most COUNT lines
  -o, --output=FILE         write result to FILE instead of standard output
      --random-source=FILE  get random bytes from FILE
  -r, --repeat              output lines can be repeated
  -z, --zero-terminated     line delimiter is NUL, not newline
`+ancillary('shuf')};
}
function input_from_argv(operand:string[],eolbyte:number):Uint8Array[]{return operand.map(x=>encode.encode(x+String.fromCharCode(eolbyte)));}
// readlinebuffer_delim/next_line: preserve raw bytes and append a missing delimiter.
async function* input_lines(infile:ShufInput,eolbyte:number):AsyncGenerator<Uint8Array>{
	let pending:Uint8Array=new Uint8Array(0);
	while(true){
		const chunk=await infile.read(65536);
		if(!chunk.length)break;
		const buf=new Uint8Array(pending.length+chunk.length);buf.set(pending);buf.set(chunk,pending.length);
		let start=0;
		for(let p=0;p<buf.length;p++)if(buf[p]===eolbyte){yield buf.slice(start,p+1);start=p+1;}
		pending=buf.slice(start);
	}
	if(pending.length){const buf=new Uint8Array(pending.length+1);buf.set(pending);buf[pending.length]=eolbyte;yield buf;}
}
async function read_input_reservoir_sampling(infile:ShufInput,eolbyte:number,k:bigint,s:RandintSource):Promise<Uint8Array[]>{
	let n_lines=0n;const rsrv:Uint8Array[]=[];const lines=input_lines(infile,eolbyte);
	for(;n_lines<k;n_lines++){
		const line=await lines.next();if(line.done)return rsrv;rsrv.push(line.value);
	}
	// GNU selects a fate before reading the next line, including EOF.
	for(;;){const j=await s.choose(n_lines+1n);const line=await lines.next();if(line.done)break;if(j<k)rsrv[Number(j)]=line.value;n_lines++;if(n_lines>SIZE_MAX)throw Error('too many input lines: Value too large for defined data type');}
	return rsrv;
}
async function write_permuted_output_reservoir(n_lines:bigint,lines:Uint8Array[],permutation:bigint[],out:ShufOutput):Promise<void>{for(let i=0;i<Number(n_lines);i++)await out.write(lines[Number(permutation[i])]);}
async function read_input(infile:ShufInput,eolbyte:number):Promise<Uint8Array[]>{const lines:Uint8Array[]=[];for await(const line of input_lines(infile,eolbyte))lines.push(line);return lines;}
async function write_permuted_lines(n_lines:bigint,line:Uint8Array[],permutation:bigint[],out:ShufOutput):Promise<void>{for(let i=0;i<Number(n_lines);i++)await out.write(line[Number(permutation[i])]);}
async function write_permuted_numbers(n_lines:bigint,lo_input:bigint,permutation:bigint[],eolbyte:number,out:ShufOutput):Promise<void>{for(let i=0;i<Number(n_lines);i++)await out.write(encode.encode(String(lo_input+permutation[i])+String.fromCharCode(eolbyte)));}
async function write_random_numbers(s:RandintSource,count:bigint,lo_input:bigint,hi_input:bigint,eolbyte:number,out:ShufOutput):Promise<void>{const range=hi_input-lo_input+1n;for(let i=0n;i<count;i++)await out.write(encode.encode(String(lo_input+await s.choose(range))+String.fromCharCode(eolbyte)));}
async function write_random_lines(s:RandintSource,count:bigint,lines:Uint8Array[],n_lines:bigint,out:ShufOutput):Promise<void>{for(let i=0n;i<count;i++)await out.write(lines[Number(await s.choose(n_lines))]);}
export async function main(argv:readonly string[],io:ShufIO,env:Record<string,string>={}):Promise<CommandResult>{
	let echo=false,input_range=false,lo_input=SIZE_MAX,hi_input=0n,head_lines=IDX_MAX,outfile:string|undefined,random_source:string|undefined,eolbyte=10,repeat=false;
	const operand:string[]=[];
	const error=(message:string):CommandResult=>({status:1,stdout:'',stderr:`shuf: ${message}\n`});
	const bad=(message:string)=>usage(1,`shuf: ${message}\n`);
	const longopts:Record<string,string>={echo:'e','input-range':'i','head-count':'n',output:'o','random-source':'random',repeat:'r','zero-terminated':'z',help:'help',version:'version'};
	for(let i=0;i<argv.length;i++){
		const arg=argv[i];
		if(arg==='--'){operand.push(...argv.slice(i+1));break;}
		if(arg==='-'||!arg.startsWith('-')){operand.push(arg);if(env.POSIXLY_CORRECT!==undefined){operand.push(...argv.slice(i+1));break;}continue;}
		const options:[string,string|undefined][]=[];
		if(arg.startsWith('--')){
			const eq=arg.indexOf('='),name=arg.slice(2,eq<0?undefined:eq),matches=Object.keys(longopts).filter(k=>k.startsWith(name));
			const key=matches.includes(name)?name:matches.length===1?matches[0]:undefined;
			if(!key)return bad(matches.length?`option '${arg}' is ambiguous; possibilities: ${matches.map(k=>"'--"+k+"'").join(' ')}`:`unrecognized option '${arg}'`);
			const c=longopts[key],takesArg=['i','n','o','random'].includes(c);
			if(!takesArg&&eq>=0)return bad(`option '--${key}' doesn't allow an argument`);
			const optarg=eq>=0?arg.slice(eq+1):takesArg?argv[++i]:undefined;
			if(takesArg&&optarg===undefined)return bad(`option '--${key}' requires an argument`);
			options.push([c,optarg]);
		}else for(let j=1;j<arg.length;j++){
			const c=arg[j];if(!'einorz'.includes(c))return bad(`invalid option -- '${c}'`);
			if('ino'.includes(c)){const value=arg.slice(j+1)||argv[++i];if(value===undefined)return bad(`option requires an argument -- '${c}'`);options.push([c,value]);break;}
			options.push([c,undefined]);
		}
		for(const [c,optarg] of options)switch(c){
			case 'e':echo=true;break;
			case 'i':{
				if(input_range)return error('multiple -i options specified');input_range=true;
				const m=/^\s*\+?(\d+)-\s*\+?(\d+)$/.exec(optarg!);
				if(!m)return error(`invalid input range: ${q(optarg!)}`);
				lo_input=BigInt(m[1]);hi_input=BigInt(m[2]);
				if(lo_input>SIZE_MAX||hi_input>SIZE_MAX)return error(`invalid input range: ${q(optarg!)}: Value too large for defined data type`);
				const n_lines=BigInt.asUintN(64,hi_input-lo_input+1n);
				if((lo_input<=hi_input)===(n_lines===0n))return error(`invalid input range: ${q(optarg!)}`);
				break;
			}
			case 'n':{
				if(!/^\s*\+?\d+$/.test(optarg!))return error(`invalid line count: ${q(optarg!)}`);
				const argval=BigInt(optarg!);if(argval<head_lines)head_lines=argval;break;
			}
			case 'o':if(outfile!==undefined&&outfile!==optarg)return error('multiple output files specified');outfile=optarg;break;
			case 'random':if(random_source!==undefined&&random_source!==optarg)return error('multiple random sources specified');random_source=optarg;break;
			case 'r':repeat=true;break;
			case 'z':eolbyte=0;break;
			case 'help':return usage(0);
			case 'version':return {stdout:version('shuf','Paul Eggert'),stderr:'',status:0};
		}
	}
	if(echo&&input_range)return bad('cannot combine -e and -i options');
	if(input_range?operand.length>0:!echo&&operand.length>1)return bad(`extra operand ${q(operand[input_range?0:1])}`);
	let n_lines=0n,line:Uint8Array[]=[],reservoir:Uint8Array[]=[],use_reservoir_sampling=false;
	let infile:ShufInput|undefined,random:ShufRandom|undefined,out:ShufOutput|undefined;
	try{
		if(head_lines===0n)n_lines=0n;
		else if(echo){line=input_from_argv(operand,eolbyte);n_lines=BigInt(line.length);}
		else if(input_range)n_lines=hi_input-lo_input+1n;
		else{
			try{infile=await io.input(operand[0]);}catch(e){return error(`${quote(operand[0]??'-')}: ${reason(e)}`);}
			if(repeat||head_lines===IDX_MAX||(infile.size!==undefined&&infile.size<=RESERVOIR_MIN_INPUT)){
				try{line=await read_input(infile,eolbyte);n_lines=BigInt(line.length);}catch(e){return error(`read error: ${reason(e)}`);}
			}else{use_reservoir_sampling=true;n_lines=SIZE_MAX;}
		}
		let ahead_lines=repeat||head_lines<n_lines?head_lines:n_lines;
		try{random=await io.random(random_source,use_reservoir_sampling||repeat?SIZE_MAX:randperm_bound(ahead_lines,n_lines));}catch(e){return error(`${quote(random_source??'getrandom')}: ${reason(e)}`);}
		const s=new RandintSource(async size=>{const bytes=await random!.read(size);if(bytes.length!==size)throw Error(`${q(random_source??'getrandom')}: end of file`);return bytes;});
		if(use_reservoir_sampling){reservoir=await read_input_reservoir_sampling(infile!,eolbyte,ahead_lines,s);ahead_lines=n_lines=BigInt(reservoir.length);}
		if(infile){try{await infile.close();}catch(e){return error(`read error: ${reason(e)}`);}infile=undefined;}
		const permutation=repeat?[]:await randperm_new(s,ahead_lines,n_lines);
		try{out=await io.output(outfile);}catch(e){return error(`${quote(outfile??'standard output')}: ${reason(e)}`);}
		if(repeat){if(head_lines!==0n){if(n_lines===0n)return error('no lines to repeat');if(input_range)await write_random_numbers(s,ahead_lines,lo_input,hi_input,eolbyte,out);else await write_random_lines(s,ahead_lines,line,n_lines,out);}}
		else if(use_reservoir_sampling)await write_permuted_output_reservoir(n_lines,reservoir,permutation,out);
		else if(input_range)await write_permuted_numbers(ahead_lines,lo_input,permutation,eolbyte,out);
		else await write_permuted_lines(ahead_lines,line,permutation,out);
		return {stdout:'',stderr:'',status:0};
	}catch(e){return error(reason(e));}
	finally{await infile?.close().catch(()=>{});await random?.close().catch(()=>{});await out?.close().catch(()=>{});}
}
