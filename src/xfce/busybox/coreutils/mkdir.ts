// BusyBox 1.37.0 coreutils/mkdir.c (GPL-2.0-or-later).
// Copyright (C) 2001 Matt Kraai. SELINUX and FEATURE_VERBOSE disabled.
import { getopt_long,go,no_argument,required_argument } from '../runtime/getopt.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_error_msg_and_die } from '../libbb/verror_msg.ts';
import { bb_parse_mode } from '../libbb/parse_mode.ts';
import { bb_make_directory } from '../libbb/make_directory.ts';

export function mkdir_main(argc:number,argv:string[]):number{
	let smode:string|null=null,recur=false;
	go.optind=0;go.opterr=0;
	for(;;){
		const c=getopt_long(argc,argv,'m:pv',[{name:'mode',has_arg:required_argument,val:109},{name:'parents',has_arg:no_argument,val:112}]);
		if(c===-1)break;
		if(c===109)smode=go.optarg;
		else if(c===112)recur=true;
		else if(c!==118)bb_show_usage();
	}
	let mode=-1;
	if(smode!==null){mode=bb_parse_mode(smode,0o777);if(mode===-1)bb_error_msg_and_die("invalid mode '%s'",smode);}
	if(go.optind===argc)bb_show_usage();
	let status=0;
	for(const path of argv.slice(go.optind))if(bb_make_directory(path,mode,recur))status=1;
	return status;
}
