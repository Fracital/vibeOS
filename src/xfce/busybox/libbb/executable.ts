// BusyBox 1.37.0 libbb/executable.c and concat_path_file.c (GPL-2.0-or-later).
// Copyright (C) 2006 Gabriel Somlo.
import { access,stat } from '../runtime/libc.ts';
import { X_OK,S_IFMT,S_IFREG } from '../runtime/syscalls.ts';
export function concat_path_file(path:string,filename:string):string{
	return path+(path.endsWith('/')?'':'/')+filename.replace(/^\/+/, '');
}
export function file_is_executable(name:string):boolean{
	return access(name,X_OK)===0&&((stat(name)?.mode??0)&S_IFMT)===S_IFREG;
}
export function* find_executable(filename:string,path:string):Generator<string>{
	for(const component of path.split(':')){
		const p=concat_path_file(component||'.',filename);
		if(file_is_executable(p))yield p;
	}
}

import { execvp } from '../runtime/execvp.ts';
import { errno } from '../runtime/libc.ts';
import { ENOENT } from '../runtime/errno.ts';
import { G } from './default_error_retval.ts';
import { bb_perror_msg_and_die } from './perror_msg.ts';

// FEATURE_PREFER_APPLETS is off: BB_EXECVP is execvp ()
export function BB_EXECVP_or_die(argv: string[]): never {
	execvp(argv[0], argv);
	// SUSv3-mandated exit codes
	G.xfunc_error_retval = errno() === ENOENT ? 127 : 126;
	return bb_perror_msg_and_die("can't execute '%s'", argv[0]);
}
