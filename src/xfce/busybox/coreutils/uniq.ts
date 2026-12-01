// BusyBox 1.37.0, coreutils/uniq.c (GPL-2.0-or-later).
// Copyright (C) 2005 Manuel Novoa III.
import { close } from '../runtime/libc.ts';
import { O_RDONLY, O_WRONLY, O_CREAT, O_TRUNC } from '../runtime/syscalls.ts';
import { getopt_long, go } from '../runtime/getopt.ts';
import { printf } from '../runtime/printf.ts';
import { stdin, stdout, fflush, fputs, putchar } from '../runtime/stdio.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { xopen, xmove_fd, die_if_ferror } from '../libbb/xfuncs_printf.ts';
import { xatou_range } from '../libbb/xatonum.ts';
import { xmalloc_fgetline } from '../libbb/get_line_from_file.ts';
import { bb_simple_perror_msg_and_die } from '../libbb/perror_msg.ts';

const OPT_c=1, OPT_d=2, OPT_u=4, OPT_i=64, OPT_z=128;
const isspace=(c:string|undefined)=>c!==undefined&&/[\t\n\v\f\r ]/.test(c);

export function uniq_main(argc:number, argv:string[]):number {
	let skip_fields=0, skip_chars=0, max_chars=0x7fffffff, opt=0;
	go.optind=0;
	for (;;) {
		const c=getopt_long(argc,argv,'cduf:s:w:iz',null);
		if(c===-1)break;
		const bit='cdufswiz'.indexOf(String.fromCharCode(c));
		if(bit<0)bb_show_usage();
		opt|=1<<bit;
		if(bit>=3&&bit<=5) {
			const n=xatou_range(go.optarg!,0,0x7fffffff);
			if(bit===3)skip_fields=n;
			else if(bit===4)skip_chars=n;
			else max_chars=n;
		}
	}
	argv=argv.slice(go.optind);
	const input_filename=argv[0];
	if(input_filename!==undefined){
		if(input_filename!=='-'){close(0);xopen(input_filename,O_RDONLY);}
		if(argv[1]!==undefined){
			if(argv[2]!==undefined)bb_show_usage();
			if(argv[1]!=='-')xmove_fd(xopen(argv[1],O_WRONLY|O_CREAT|O_TRUNC),1);
		}
	}
	const compare=(line:string):string=>{
		let p=0;
		for(let i=skip_fields;i&&p<line.length;i--){
			while(isspace(line[p]))p++;
			while(p<line.length&&!isspace(line[p]))p++;
		}
		const s=line.slice(p+skip_chars,p+skip_chars+max_chars);
		return opt&OPT_i?s.replace(/[A-Z]/g,ch=>ch.toLowerCase()):s;
	};
	let cur_line:string|null=null,cur_compare:string|null=null;
	do {
		const old_line:string|null=cur_line,old_compare:string|null=cur_compare;
		let dups=0;
		while((cur_line=xmalloc_fgetline(stdin))!==null){
			cur_compare=compare(cur_line);
			if(old_line===null||old_compare!==cur_compare)break;
			dups=(dups+1)>>>0;
		}
		if(old_line!==null&&!(opt&(dups?OPT_u:OPT_d))){
			if(opt&OPT_c)printf('%7lu ',(dups+1)>>>0);
			fputs(old_line,stdout);
			putchar(opt&OPT_z?0:10);
		}
	}while(cur_line!==null);
	die_if_ferror(stdin,input_filename??'(null)');
	if(fflush(stdout))bb_simple_perror_msg_and_die('standard output');
	return 0;
}
