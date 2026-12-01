// BusyBox 1.37.0, coreutils/head.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III. FEATURE_FANCY_HEAD enabled.
import { getopt, go } from '../runtime/getopt.ts';
import { stdin, stdout, fopen, getc, putchar, fputs, fflush, type FILE } from '../runtime/stdio.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { xatoul_sfx, bkm_suffixes } from '../libbb/xatonum.ts';
import { xmalloc_fgets } from '../libbb/get_line_from_file.ts';
import { bb_simple_perror_msg, bb_simple_perror_msg_and_die } from '../libbb/perror_msg.ts';
import { bb_error_msg, bb_simple_error_msg_and_die } from '../libbb/verror_msg.ts';
import { fclose_if_not_stdin } from '../libbb/fclose_nonstdin.ts';
import { die_if_ferror_stdout } from '../libbb/xfuncs_printf.ts';

function print_first_N(fp:FILE,count:number,bytes:boolean):void{
	while(count){
		const c=getc(fp);
		if(c<0)break;
		if(bytes||c===10)count--;
		putchar(c);
	}
}

// The upstream circle delays output by COUNT units. Allocate only as
// input arrives; this avoids eagerly reserving gigabytes for large counts.
function print_except_N<T>(read:()=>T|null,write:(v:T)=>void,count:number):void{
	const circle:T[]=[];
	let head=0;
	for(;;){
		const c=read();
		if(c===null)return;
		if(circle.length<count){circle.push(c);continue;}
		if(count===0){write(c);continue;}
		write(circle[head]);circle[head]=c;
		if(++head===count)head=0;
	}
}

function print_except_N_last_bytes(fp:FILE,count:number):void{
	print_except_N(()=>{const c=getc(fp);return c<0?null:c;},putchar,count);
}
function print_except_N_last_lines(fp:FILE,count:number):void{
	print_except_N(()=>xmalloc_fgets(fp),line=>fputs(line,stdout),count);
}

export function head_main(argc:number,argv:string[]):number{
	let count=10,header_threshhold=1,count_bytes=false,negative_N=false;
	const eat_num=(p:string):number=>{
		if(p.startsWith('-')){negative_N=true;p=p.slice(1);}
		return xatoul_sfx(p,bkm_suffixes);
	};
	if(/^-[0-9]/.test(argv[1]??'')){
		argv=argv.slice(1);argc--;count=eat_num(argv[0].slice(1));
	}
	go.optind=0;
	for(;;){
		const opt=getopt(argc,argv,'n:c:qv');
		if(opt===-1)break;
		switch(opt){
			case 113: header_threshhold=0x7fffffff;break;
			case 118: header_threshhold=-1;break;
			case 99: count_bytes=true;
			// fall through
			case 110: count=eat_num(go.optarg!);break;
			default: bb_show_usage();
		}
	}
	argv=argv.slice(go.optind);
	if(argv.length<=header_threshhold)header_threshhold=0;
	if(!argv.length)argv=['-'];
	if(negative_N&&count>=0x7fffffff/4)bb_error_msg('count is too big: %lu',count);
	if(negative_N&&count===0xffffffff)bb_simple_error_msg_and_die('memory exhausted');
	let retval=0,first=true;
	for(const name of argv){
		const fp=name==='-'?stdin:fopen(name,'r');
		if(fp){
			const label=fp===stdin?'standard input':name;
			if(header_threshhold)fputs((first?'':'\n')+'==> '+label+' <==\n',stdout);
			if(negative_N){
				if(count_bytes)print_except_N_last_bytes(fp,count);
				else print_except_N_last_lines(fp,count);
			}else print_first_N(fp,count,count_bytes);
			die_if_ferror_stdout();
			if(fclose_if_not_stdin(fp)){bb_simple_perror_msg(label);retval=1;}
		}else{bb_simple_perror_msg(name);retval=1;}
		first=false;
	}
	if(fflush(stdout))bb_simple_perror_msg_and_die('standard output');
	return retval;
}
