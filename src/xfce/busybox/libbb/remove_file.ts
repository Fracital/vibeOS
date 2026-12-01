// BusyBox 1.37.0 libbb/remove_file.c (GPL-2.0-or-later).
// Copyright (C) 2001 Matt Kraai. FEATURE_VERBOSE disabled.
import {lstat,access,isatty,opendir,readdir,closedir,rmdir,unlink,errno} from '../runtime/libc.ts';
import {S_IFMT,S_IFDIR,S_IFLNK,W_OK} from '../runtime/syscalls.ts';
import {ENOENT} from '../runtime/errno.ts';
import {fputs,stderr} from '../runtime/stdio.ts';
import {app} from './appletlib.ts';
import {bb_error_msg} from './verror_msg.ts';
import {bb_perror_msg} from './perror_msg.ts';
import {bb_ask_y_confirmation} from './ask_confirmation.ts';
import {concat_path_file} from './executable.ts';

export interface RemoveFlags{force:boolean;interactive:boolean;recur:boolean}
export function remove_file(path:string,flags:RemoveFlags):number{
	const st=lstat(path);
	if(st===null){
		if(errno()!==ENOENT){bb_perror_msg("can't stat '%s'",path);return -1;}
		if(!flags.force){bb_perror_msg("can't remove '%s'",path);return -1;}
		return 0;
	}
	const kind=st.mode&S_IFMT;
	const ask=(phrase:string):boolean=>{
		fputs(app.applet_name+': '+phrase+" '"+path+"'? ",stderr);
		return bb_ask_y_confirmation();
	};
	if(kind===S_IFDIR){
		if(!flags.recur){bb_error_msg("'%s' is a directory",path);return -1;}
		if((!flags.force&&access(path,W_OK)<0&&isatty(0))||flags.interactive)
			if(!ask('descend into directory'))return 0;
		const dir=opendir(path);
		if(!dir)return -1;
		let status=0;
		try{
			for(let d;(d=readdir(dir))!==null;){
				if(d.d_name==='.'||d.d_name==='..')continue;
				if(remove_file(concat_path_file(path,d.d_name),flags)<0)status=-1;
			}
		}finally{closedir(dir);}
		if(flags.interactive&&!ask('remove directory'))return status;
		if(status===0&&rmdir(path)<0){bb_perror_msg("can't remove '%s'",path);return -1;}
		return status;
	}
	if((!flags.force&&access(path,W_OK)<0&&kind!==S_IFLNK&&isatty(0))||flags.interactive)
		if(!ask('remove'))return 0;
	if(unlink(path)<0){bb_perror_msg("can't remove '%s'",path);return -1;}
	return 0;
}
