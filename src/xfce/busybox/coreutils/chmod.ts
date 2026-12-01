// BusyBox 1.37.0 coreutils/chmod.c and libbb/recursive_action.c
// (GPL-2.0-or-later). Copyright (C) 1999-2004 Erik Andersen;
// 2002 Vladimir Oleynik. DESKTOP disabled, no symlink recursion.
import { chmod,stat,lstat,opendir,readdir,closedir } from '../runtime/libc.ts';
import { S_IFMT,S_IFDIR,S_IFLNK } from '../runtime/syscalls.ts';
import { getopt_long,go } from '../runtime/getopt.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_error_msg_and_die } from '../libbb/verror_msg.ts';
import { bb_simple_perror_msg } from '../libbb/perror_msg.ts';
import { bb_parse_mode } from '../libbb/parse_mode.ts';
import { concat_path_file } from '../libbb/executable.ts';

export function chmod_main(argc:number,argv:string[]):number{
	let changed=-1,recurse=false;
	for(let i=1;i<argc;i++){
		const arg=argv[i];
		if(!arg.startsWith('-'))break;
		if(arg.length>1&&!'-R'.includes(arg[1])){
			changed=i;argv[i]='a'+arg.slice(1);break;
		}
	}
	const adjusted=changed<0?null:argv[changed];
	go.optind=0;go.opterr=0;
	for(;;){
		const c=getopt_long(argc,argv,'R',null);
		if(c===-1)break;
		if(c!==82)bb_show_usage();
		recurse=true;
	}
	if(adjusted!==null){
		const index=argv.indexOf(adjusted,go.optind);
		if(index>=0)argv[index]='-'+adjusted.slice(1);
	}
	if(argc-go.optind<2)bb_show_usage();
	const smode=argv[go.optind];
	const fail=(name:string):boolean=>{bb_simple_perror_msg(name);return false;};
	const action=(name:string,depth:number,mode:number):boolean=>{
		if(depth===0){
			const st=stat(name);
			if(!st)return fail(name);
			mode=st.mode;
		}else if((mode&S_IFMT)===S_IFLNK)return true;
		const newmode=bb_parse_mode(smode,mode);
		if(newmode===-1)bb_error_msg_and_die("invalid mode '%s'",smode);
		return chmod(name,newmode)===0||fail(name);
	};
	const recursive_action=(name:string,depth:number):boolean=>{
		const st=lstat(name);
		if(!st)return fail(name);
		if(!recurse||(st.mode&S_IFMT)!==S_IFDIR)return action(name,depth,st.mode);
		if(!action(name,depth,st.mode))return fail(name);
		const dir=opendir(name);
		if(!dir)return fail(name);
		let ok=true;
		try{
			for(let item;(item=readdir(dir))!==null;){
				if(item.d_name==='.'||item.d_name==='..')continue;
				if(!recursive_action(concat_path_file(name,item.d_name),depth+1))ok=false;
			}
		}finally{closedir(dir);}
		return ok;
	};
	let status=0;
	for(const path of argv.slice(go.optind+1))if(!recursive_action(path,0))status=1;
	return status;
}
