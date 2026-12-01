// BusyBox 1.37.0 libbb/make_directory.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III. FEATURE_VERBOSE disabled.
import { mkdir,chmod,stat,umask,errno } from '../runtime/libc.ts';
import { EEXIST,EISDIR } from '../runtime/errno.ts';
import { S_IFMT,S_IFDIR } from '../runtime/syscalls.ts';
import { bb_perror_msg } from './perror_msg.ts';

export function bb_make_directory(path:string,mode:number,recur:boolean):number{
	if(path==='/'||path==='.')return 0;
	let original:number|null=null, current:number|null=null, i=0;
	try{
		for(;;){
			if(recur){
				while(i<path.length&&path[i]!=='/')i++;
				while(path[i]==='/')i++;
			}else i=path.length;
			const intermediate=i<path.length;
			const target=path.slice(0,i);
			if(intermediate&&original===null){
				original=umask(0);
				current=original&~0o300;
				if(current)umask(current);
			}else if(!intermediate&&original!==null&&current!==original){
				umask(original);current=original;
			}
			if(mkdir(target,0o777)<0){
				const err=errno();
				if((err!==EEXIST&&err!==EISDIR)||!recur||((stat(target)?.mode??0)&S_IFMT)!==S_IFDIR){
					bb_perror_msg("can't create directory '%s'",target);return -1;
				}
				if(!intermediate)return 0;
			}else if(!intermediate){
				if(mode!==-1&&chmod(target,mode)<0){
					bb_perror_msg("can't set permissions of directory '%s'",target);return -1;
				}
				return 0;
			}
		}
	}finally{if(original!==null&&current!==original)umask(original);}
}
