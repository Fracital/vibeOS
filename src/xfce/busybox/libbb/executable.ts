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
