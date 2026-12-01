// BusyBox 1.37.0 coreutils/rmdir.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III. FEATURE_VERBOSE disabled.
import { getopt_long,go,no_argument } from '../runtime/getopt.ts';
import { rmdir,errno } from '../runtime/libc.ts';
import { ENOTEMPTY } from '../runtime/errno.ts';
import { bb_perror_msg } from '../libbb/perror_msg.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { dirname } from './dirname.ts';

export function rmdir_main(argc:number,argv:string[]):number{
	let parents=false,ignore=false,status=0;
	go.optind=0;go.opterr=0;
	for(;;){
		const c=getopt_long(argc,argv,'pv',[{name:'parents',has_arg:no_argument,val:112},{name:'ignore-fail-on-non-empty',has_arg:no_argument,val:255}]);
		if(c===-1)break;
		if(c===112)parents=true;
		else if(c===255)ignore=true;
		else if(c!==118)bb_show_usage();
	}
	if(go.optind===argc)bb_show_usage();
	for(let path of argv.slice(go.optind)){
		for(;;){
			if(rmdir(path)<0){
				if(ignore&&errno()===ENOTEMPTY)break;
				bb_perror_msg("'%s'",path);status=1;
			}else if(parents){
				path=dirname(path);
				if(path!=='.')continue;
			}
			break;
		}
	}
	return status;
}
