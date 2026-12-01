// BusyBox 1.37.0 coreutils/rm.c (GPL-2.0-or-later).
// Copyright (C) 2001 Matt Kraai.
import {getopt_long,go} from '../runtime/getopt.ts';
import {bb_show_usage} from '../libbb/appletlib.ts';
import {bb_simple_error_msg} from '../libbb/verror_msg.ts';
import {bb_get_last_path_component_strip} from '../libbb/get_last_path_component.ts';
import {remove_file,type RemoveFlags} from '../libbb/remove_file.ts';

export function rm_main(argc:number,argv:string[]):number{
	const flags:RemoveFlags={force:false,interactive:false,recur:false};
	go.optind=0;go.opterr=1;
	for(;;){
		const c=getopt_long(argc,argv,'fiRrv',null);
		if(c===-1)break;
		if(c===102){flags.force=true;flags.interactive=false;}
		else if(c===105){flags.force=false;flags.interactive=true;}
		else if(c===82||c===114)flags.recur=true;
		else if(c!==118)bb_show_usage();
	}
	if(go.optind===argc&&!flags.force)bb_show_usage();
	let status=0;
	for(const arg of argv.slice(go.optind)){
		const {path,last}=bb_get_last_path_component_strip(arg);
		if(last==='.'||last==='..')bb_simple_error_msg("can't remove '.' or '..'");
		else if(remove_file(path,flags)>=0)continue;
		status=1;
	}
	return status;
}
