// GNU coreutils 9.7 src/truncate.c (GPL-3.0-or-later).
// Copyright (C) 2008-2025 Free Software Foundation, Inc.
// Written by Padraig Brady.
import { ancillary, version, reasons, quote, type CommandResult } from './common';

export interface TruncateStat { size: bigint; blksize: bigint; usable_st_size: boolean }
export interface TruncateIO {
	stat(path: string): Promise<TruncateStat>;
	open(path: string, writing: boolean, create: boolean): Promise<number>;
	fstat(fd: number): Promise<TruncateStat>;
	seek_end(fd: number): Promise<bigint>;
	ftruncate(fd: number, size: bigint): Promise<void>;
	close(fd: number): Promise<void>;
}
const OFF_T_MAX = (1n << 63n) - 1n;
const OFF_T_MIN = -(1n << 63n);
const q = (s: string) => quote(s) === s ? "'" + s + "'" : quote(s);
const code = (e: unknown): string => (e as {code?:string})?.code ?? 'EIO';
const reason = (e: unknown): string => ({...reasons,EISDIR:'Is a directory',EFBIG:'File too large',ENOSPC:'No space left on device',EROFS:'Read-only file system',ENXIO:'No such device or address',ESPIPE:'Illegal seek',EBADF:'Bad file descriptor'}[code(e)] ?? String(e));
type RelMode = 'abs'|'rel'|'min'|'max'|'rdn'|'rup';
function usage(status: number, message = ''): CommandResult {
	if (status) return {stdout:'',stderr:message + "Try 'truncate --help' for more information.\n",status};
	return {status:0,stderr:'',stdout:`Usage: truncate OPTION... FILE...
Shrink or extend the size of each FILE to the specified size

A FILE argument that does not exist is created.

If a FILE is larger than the specified size, the extra data is lost.
If a FILE is shorter, it is extended and the sparse extended part (hole)
reads as zero bytes.

Mandatory arguments to long options are mandatory for short options too.
  -c, --no-create        do not create any files
  -o, --io-blocks        treat SIZE as number of IO blocks instead of bytes
  -r, --reference=RFILE  base size on RFILE
  -s, --size=SIZE        set or adjust the file size by SIZE bytes
` + ancillary('truncate').replace('\n\nGNU coreutils', `

The SIZE argument is an integer and optional unit (example: 10K is 10*1024).
Units are K,M,G,T,P,E,Z,Y,R,Q (powers of 1024) or KB,MB,... (powers of 1000).
Binary prefixes can be used, too: KiB=K, MiB=M, and so on.

SIZE may also be prefixed by one of the following modifying characters:
'+' extend by, '-' reduce by, '<' at most, '>' at least,
'/' round down to multiple of, '%' round up to multiple of.

GNU coreutils`)};
}

async function do_ftruncate(fd: number, fname: string, ssize: bigint, rsize: bigint, rel_mode: RelMode, block_mode: boolean, io: TruncateIO): Promise<string> {
	let sb: TruncateStat | undefined;
	let nsize: bigint;
	if (block_mode || (rel_mode !== 'abs' && rsize < 0n)) {
		try { sb = await io.fstat(fd); } catch (e) { return `cannot fstat ${q(fname)}: ${reason(e)}`; }
	}
	if (block_mode) {
		const blksize = sb!.blksize;
		const ssize0 = ssize;
		ssize *= blksize;
		if (ssize < OFF_T_MIN || ssize > OFF_T_MAX) return `overflow in ${ssize0} * ${blksize} byte blocks for file ${q(fname)}`;
	}
	if (rel_mode !== 'abs') {
		let fsize: bigint;
		if (rsize >= 0n) fsize = rsize;
		else if (sb!.usable_st_size) {
			fsize = sb!.size;
			if (fsize < 0n) return `${q(fname)} has unusable, apparently negative size`;
		} else {
			try { fsize = await io.seek_end(fd); } catch (e) {return `cannot get the size of ${q(fname)}: ${reason(e)}`;}
		}
		if (rel_mode === 'min') nsize = fsize > ssize ? fsize : ssize;
		else if (rel_mode === 'max') nsize = fsize < ssize ? fsize : ssize;
		else if (rel_mode === 'rdn') nsize = fsize - fsize % ssize;
		else {
			if (rel_mode === 'rup') { const r = fsize % ssize; ssize = r === 0n ? 0n : ssize - r; }
			nsize = fsize + ssize;
			if (nsize < OFF_T_MIN || nsize > OFF_T_MAX) return `overflow extending size of file ${q(fname)}`;
		}
	} else nsize = ssize;
	if (nsize < 0n) nsize = 0n;
	try { await io.ftruncate(fd, nsize); }
	catch (e) {return `failed to truncate ${q(fname)} at ${nsize} bytes: ${reason(e)}`;}
	return '';
}

// xdectoimax/xstrtoimax: decimal input and the suffixes allowed by truncate.
function size_value(value: string): bigint | undefined {
	const match = /^([+-]?\d*)([EgGkKmMPQRtTYZ](?:i?B)?)?$/.exec(value);
	if (!match || (!match[1] && !match[2]) || /^[+-]$/.test(match[1])) return;
	const number = BigInt(match[1] || '1');
	const suffix = match[2];
	if (!suffix) return number;
	const power = 'KMGTPEZYRQ'.indexOf(suffix[0].toUpperCase()) + 1;
	return number * BigInt(suffix.endsWith('B') && !suffix.endsWith('iB') ? 1000 : 1024) ** BigInt(power);
}

export async function main(argv: readonly string[], io: TruncateIO, env: Record<string,string> = {}): Promise<CommandResult> {
	let got_size = false, size = 0n, rsize = -1n, rel_mode: RelMode = 'abs';
	let no_create = false, block_mode = false, ref_file: string | undefined;
	const operands: string[] = [];
	const error = (message: string): CommandResult => ({stdout:'',stderr:`truncate: ${message}\n`,status:1});
	const bad = (message: string) => usage(1,`truncate: ${message}\n`);
	const longopts: Record<string,string> = {'no-create':'c','io-blocks':'o',reference:'r',size:'s',help:'help',version:'version'};
	for (let i=0;i<argv.length;i++) {
		const arg = argv[i];
		if (arg === '--') { operands.push(...argv.slice(i+1)); break; }
		if (arg === '-' || !arg.startsWith('-')) { operands.push(arg); if (env.POSIXLY_CORRECT !== undefined) {operands.push(...argv.slice(i+1));break;} continue; }
		const options: [string,string|undefined][] = [];
		if (arg.startsWith('--')) {
			const eq=arg.indexOf('='), name=arg.slice(2,eq<0?undefined:eq);
			const key=Object.keys(longopts).find(k=>k.startsWith(name));
			if (!key) return bad(`unrecognized option '${arg}'`);
			const c=longopts[key];
			const takesArg=c==='r'||c==='s';
			if (!takesArg && eq>=0) return bad(`option '--${key}' doesn't allow an argument`);
			const optarg=eq>=0?arg.slice(eq+1):takesArg?argv[++i]:undefined;
			if(takesArg && optarg===undefined) return bad(`option '--${key}' requires an argument`);
			options.push([c,optarg]);
		} else for(let j=1;j<arg.length;j++) {
			const c=arg[j];
			if (!'cors'.includes(c)) return bad(`invalid option -- '${c}'`);
			if(c==='s'||c==='r'){const value=arg.slice(j+1)||argv[++i];if(value===undefined)return bad(`option requires an argument -- '${c}'`);options.push([c,value]);break;}
			options.push([c,undefined]);
		}
		for (const [c,value] of options) switch(c) {
			case 'c': no_create=true;break;
			case 'o': block_mode=true;break;
			case 'r': ref_file=value;break;
			case 'help': return usage(0);
			case 'version': return {stdout:version('truncate','Padraig Brady'),stderr:'',status:0};
			case 's': {
				let optarg=value!.replace(/^[\t\n\v\f\r ]+/, '');
				const modifiers:Record<string,RelMode>={'<':'max','>':'min','/':'rdn','%':'rup'};
				if (modifiers[optarg[0]]) {rel_mode=modifiers[optarg[0]];optarg=optarg.slice(1).replace(/^[\t\n\v\f\r ]+/,'');}
				if (/^[+-]/.test(optarg)) {if(rel_mode!=='abs')return bad('multiple relative modifiers specified');rel_mode='rel';}
				const v=size_value(optarg);
				if (v===undefined) return error(`Invalid number: ${q(optarg)}`);
				if(v<OFF_T_MIN||v>OFF_T_MAX)return error(`Invalid number: ${q(optarg)}: Value too large for defined data type`);
				size=v;
				if((rel_mode==='rup'||rel_mode==='rdn')&&size===0n)return error('division by zero');
				got_size=true;break;
			}
		}
	}
	if(ref_file===undefined&&!got_size)return bad("you must specify either '--size' or '--reference'");
	if(ref_file!==undefined&&got_size&&rel_mode==='abs')return bad("you must specify a relative '--size' with '--reference'");
	if(block_mode&&!got_size)return bad("'--io-blocks' was specified but '--size' was not");
	if(!operands.length)return bad('missing file operand');
	if(ref_file!==undefined){
		let sb:TruncateStat;
		try{sb=await io.stat(ref_file);}catch(e){return error(`cannot stat ${q(ref_file)}: ${reason(e)}`);}
		let file_size:bigint;
		try{if(sb.usable_st_size)file_size=sb.size;else{const fd=await io.open(ref_file,false,false);try{file_size=await io.seek_end(fd);}finally{await io.close(fd).catch(()=>{});}}}
		catch(e){return error(`cannot get the size of ${q(ref_file)}: ${reason(e)}`);}
		if(!got_size)size=file_size;else rsize=file_size;
	}
	let stderr='';
	for(const fname of operands){
		let fd:number;
		try{fd=await io.open(fname,true,!no_create);}catch(e){if(!(no_create&&code(e)==='ENOENT'))stderr+=`truncate: cannot open ${q(fname)} for writing: ${reason(e)}\n`;continue;}
		const problem=await do_ftruncate(fd,fname,size,rsize,rel_mode,block_mode,io);
		if(problem)stderr+=`truncate: ${problem}\n`;
		try{await io.close(fd);}catch(e){stderr+=`truncate: failed to close ${q(fname)}: ${reason(e)}\n`;}
	}
	return {stdout:'',stderr,status:stderr?1:0};
}
