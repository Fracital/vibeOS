// BusyBox 1.37.0 debianutils/which.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 Erik Andersen; 2006 Gabriel Somlo.
import { getenv } from '../runtime/libc.ts';
import { puts } from '../runtime/stdio.ts';
import { getopt_long,go } from '../runtime/getopt.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_default_root_path } from '../libbb/messages.ts';
import { file_is_executable,find_executable } from '../libbb/executable.ts';

export function which_main(argc:number,argv:string[]):number{
	const env_path=getenv('PATH')??bb_default_root_path;
	let all=false,status=0;
	go.optind=0;go.opterr=1;
	for(;;){
		const c=getopt_long(argc,argv,'a',null);
		if(c===-1)break;
		if(c!==97)bb_show_usage();
		all=true;
	}
	if(go.optind===argc)bb_show_usage();
	for(const name of argv.slice(go.optind)){
		let missing=1;
		if(name.includes('/')){
			if(file_is_executable(name)){puts(name);missing=0;}
		}else for(const p of find_executable(name,env_path)){
			puts(p);missing=0;if(!all)break;
		}
		status|=missing;
	}
	return status;
}
