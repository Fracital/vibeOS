// BusyBox 1.37.0 coreutils/ln.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 Erik Andersen.
import {stat,lstat,link,symlink,rename,unlink,errno} from '../runtime/libc.ts';
import {S_IFMT,S_IFDIR,S_IFLNK} from '../runtime/syscalls.ts';
import {ENOENT} from '../runtime/errno.ts';
import {getopt_long,go} from '../runtime/getopt.ts';
import {printf} from '../runtime/printf.ts';
import {bb_show_usage} from '../libbb/appletlib.ts';
import {bb_error_msg_and_die,bb_simple_error_msg_and_die} from '../libbb/verror_msg.ts';
import {bb_simple_perror_msg} from '../libbb/perror_msg.ts';
import {bb_get_last_path_component_strip} from '../libbb/get_last_path_component.ts';
import {concat_path_file} from '../libbb/executable.ts';

const LN_SYMLINK=1,LN_FORCE=2,LN_NODEREFERENCE=4,LN_BACKUP=8,LN_VERBOSE=32,LN_LINKFILE=64;
export function ln_main(argc:number,argv:string[]):number{
	let opts=0,suffix='~';
	go.optind=0;go.opterr=1;
	for(;;){
		const c=getopt_long(argc,argv,'sfnbS:vT',null);
		if(c===-1)break;
		const i='sfnbSvT'.indexOf(String.fromCharCode(c));
		if(i<0)bb_show_usage();
		opts|=1<<i;
		if(c===83)suffix=go.optarg!;
	}
	argv=argv.slice(go.optind);
	if(!argv.length)bb_show_usage();
	if((opts&LN_LINKFILE)&&argv.length>2)bb_simple_error_msg_and_die('-T accepts 2 args max');
	let last=argv.pop()!;
	if(!argv.length){argv.push(last);last=bb_get_last_path_component_strip(last).last;}
	let status=0;
	for(const target of argv){
		let src=last;
		const destStat=opts&(LN_NODEREFERENCE|LN_LINKFILE)?lstat(src):stat(src);
		if(((destStat?.mode??0)&S_IFMT)===S_IFDIR){
			if(opts&LN_LINKFILE)bb_error_msg_and_die("'%s' is a directory",src);
			src=concat_path_file(src,bb_get_last_path_component_strip(target).last);
		}
		if(!(opts&LN_SYMLINK)&&stat(target)===null){
			if(((lstat(target)?.mode??0)&S_IFMT)!==S_IFLNK){
				bb_simple_perror_msg(target);status=1;continue;
			}
		}
		if(opts&LN_BACKUP){
			if(rename(src,src+suffix)<0&&errno()!==ENOENT){
				bb_simple_perror_msg(src);status=1;continue;
			}
			unlink(src);
		}else if(opts&LN_FORCE)unlink(src);
		if(opts&LN_VERBOSE)printf("'%s' -> '%s'\n",src,target);
		if((opts&LN_SYMLINK?symlink:link)(target,src)!==0){
			bb_simple_perror_msg(src);status=1;
		}
	}
	return status;
}
