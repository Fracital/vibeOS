/*-
 * Copyright (c) 1980 The Regents of the University of California.
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions
 * are met:
 * 1. Redistributions of source code must retain the above copyright
 *    notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright
 *    notice, this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. All advertising materials mentioning features or use of this software
 *    must display the following acknowledgement:
 *	This product includes software developed by the University of
 *	California, Berkeley and its contributors.
 * 4. Neither the name of the University nor the names of its contributors
 *    may be used to endorse or promote products derived from this software
 *    without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE REGENTS AND CONTRIBUTORS ``AS IS'' AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
 * ARE DISCLAIMED.  IN NO EVENT SHALL THE REGENTS OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
 * LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY
 * OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF
 * SUCH DAMAGE.
 *
 * Copyright (C) 2013 Karel Zak and Sami Kerola.
 * util-linux 2.41.5 misc-utils/whereis.c.
 */
import type { CommandResult } from '../coreutils/common';
const BIN_DIR=2,MAN_DIR=4,SRC_DIR=8,ALL_DIRS=14;
interface Dir {type:number;st_dev:bigint;st_ino:bigint;path:string}
export interface WhereisIO {access(path:string):Promise<void>;stat(path:string):Promise<{dev:bigint;ino:bigint;isDirectory:boolean}>;canonicalize(path:string):Promise<string>;readdir(path:string):Promise<string[]>;multiarch?:string;fnmatch(pattern:string,name:string):boolean}
const bindirs=(multiarch?:string)=>['/usr/bin','/usr/sbin','/bin','/sbin',...(multiarch?['/lib/'+multiarch,'/usr/lib/'+multiarch,'/usr/local/lib/'+multiarch]:[]),'/usr/lib','/usr/lib32','/usr/lib64','/etc','/usr/etc','/lib','/lib32','/lib64','/usr/games','/usr/games/bin','/usr/games/lib','/usr/emacs/etc','/usr/lib/emacs/*/etc','/usr/TeX/bin','/usr/tex/bin','/usr/interviews/bin/LINUX','/usr/X11R6/bin','/usr/X386/bin','/usr/bin/X11','/usr/X11/bin','/usr/X11R5/bin','/usr/local/bin','/usr/local/sbin','/usr/local/etc','/usr/local/lib','/usr/local/games','/usr/local/games/bin','/usr/local/emacs/etc','/usr/local/TeX/bin','/usr/local/tex/bin','/usr/local/bin/X11','/usr/contrib','/usr/hosts','/usr/include','/usr/g++-include','/usr/ucb','/usr/old','/usr/new','/usr/local','/usr/libexec','/usr/share','/opt/*/bin'];
const mandirs=['/usr/man/*','/usr/share/man/*','/usr/X386/man/*','/usr/X11/man/*','/usr/TeX/man/*','/usr/interviews/man/mann','/usr/share/info'];
const srcdirs=['/usr/src/*','/usr/src/lib/libc/*','/usr/src/lib/libc/net/*','/usr/src/ucb/pascal','/usr/src/ucb/pascal/utilities','/usr/src/undoc'];
function whereis_type_to_name(type:number):string{return type===BIN_DIR?'bin':type===MAN_DIR?'man':type===SRC_DIR?'src':'???';}
function usage():string{return `
Usage:
 whereis [options] [-BMS <dir>... -f] <name>

Locate the binary, source, and manual-page files for a command.

Options:
 -b         search only for binaries
 -B <dirs>  define binaries lookup path
 -m         search only for manuals and infos
 -M <dirs>  define man and info lookup path
 -s         search only for sources
 -S <dirs>  define sources lookup path
 -f         terminate <dirs> argument list
 -u         search for unusual entries
 -g         interpret name as glob (pathnames pattern)
 -l         output effective lookup paths

 -h, --help     display this help
 -V, --version  display version

For more details see whereis(1).
`;}
async function dirlist_add_dir(ls:Dir[],type:number,dir:string,io:WhereisIO):Promise<void>{
	try{await io.access(dir);const st=await io.stat(dir);if(!st.isDirectory)return;if(ls.some(x=>x.st_ino===st.ino&&x.st_dev===st.dev&&x.type===type))return;ls.push({type,st_dev:st.dev,st_ino:st.ino,path:await io.canonicalize(dir)});}catch{/* inaccessible lookup dirs are ignored */}
}
async function dirlist_add_subdir(ls:Dir[],type:number,dir:string,io:WhereisIO):Promise<void>{
	const star=dir.indexOf('*');if(star<0)return;const base=dir.slice(0,star),postfix=dir.slice(star+1);
	try{for(const d of await io.readdir(base))if(d!=='.'&&d!=='..')await dirlist_add_dir(ls,type,base+d+postfix,io);}catch{/* ignore unreadable parent */}
}
async function construct_dirlist_from_env(path:string|undefined,ls:Dir[],type:number,io:WhereisIO):Promise<void>{if(path)for(const tok of path.split(':').filter(Boolean))await dirlist_add_dir(ls,type,tok,io);}
async function construct_dirlist_from_argv(ls:Dir[],idx:number,argv:readonly string[],type:number,io:WhereisIO):Promise<number>{
	for(let i=idx;i<argv.length;i++){if(argv[i].startsWith('-'))break;await dirlist_add_dir(ls,type,argv[i],io);idx=i;}return idx;
}
async function construct_dirlist(ls:Dir[],type:number,paths:string[],io:WhereisIO):Promise<void>{for(const p of paths)if(p.includes('*'))await dirlist_add_subdir(ls,type,p,io);else await dirlist_add_dir(ls,type,p,io);}
function free_dirlist(ls:Dir[],type:number):Dir[]{return ls.filter(x=>!(x.type&type));}
function filename_equal(cp:string,dp:string,type:number,use_glob:boolean,io:WhereisIO):boolean{
	if(use_glob)return io.fnmatch(cp,dp);
	if((type&SRC_DIR)&&dp.startsWith('s.')&&filename_equal(cp,dp.slice(2),type,false,io))return true;
	let i=dp.length;
	if(type&MAN_DIR)for(const ext of ['.Z','.gz','.xz','.bz2','.zst'])if(dp.endsWith(ext)){i-=ext.length;break;}
	while(cp&&dp&&cp[0]===dp[0]){cp=cp.slice(1);dp=dp.slice(1);i--;}
	if(!cp&&!dp)return true;
	if(!(type&BIN_DIR)&&!cp&&dp[0]==='.'){i--;dp=dp.slice(1);while(i>0&&dp){i--;if(dp[0]==='.')return dp.slice(1)==='C';dp=dp.slice(1);}return true;}
	return false;
}
async function findin(dir:string,pattern:string,count:{value:number;wait?:string},type:number,uflag:boolean,use_glob:boolean,io:WhereisIO):Promise<string>{
	let names:string[];try{names=await io.readdir(dir);}catch{return '';}
	let output='';for(const name of names){if(!filename_equal(pattern,name,type,use_glob,io))continue;const path=dir+'/'+name;if(uflag&&count.value===0)count.wait=path;else if(uflag&&count.value===1&&count.wait){output+=`${pattern}: ${count.wait} ${path}`;count.wait=undefined;}else output+=' '+path;count.value++;}return output;
}
async function lookup(pattern:string,ls:Dir[],want:number,uflag:boolean,use_glob:boolean,io:WhereisIO):Promise<string>{
	const patbuf=pattern.slice(pattern.lastIndexOf('/')+1).slice(0,4095),count={value:0};let output=uflag?'':patbuf+':';
	for(const dir of ls)if(dir.type&want)output+=await findin(dir.path,patbuf,count,dir.type,uflag,use_glob,io);
	return output+(!uflag||count.value>1?'\n':'');
}
function list_dirlist(ls:Dir[]):string{return ls.map(x=>whereis_type_to_name(x.type)+': '+x.path+'\n').join('');}
export async function main(argv:readonly string[],io:WhereisIO,env:Record<string,string>={}):Promise<CommandResult>{
	let ls:Dir[]=[],want=ALL_DIRS,want_resetable=false,opt_f_missing=false,uflag=false,use_glob=false,stdout='';
	const done=(more=''):CommandResult=>({stdout:stdout+more,stderr:'',status:0});
	const bad=(s:string,help=true):CommandResult=>({stdout,stderr:`whereis: ${s}\n`+(help?"Try 'whereis --help' for more information.\n":''),status:1});
	const version='whereis from util-linux 2.41.5\n';
	if(!argv.length)return bad('not enough arguments');if(argv[0]==='--help')return done(usage());if(argv[0]==='--version')return done(version);
	await construct_dirlist(ls,BIN_DIR,bindirs(io.multiarch),io);await construct_dirlist_from_env(env.PATH,ls,BIN_DIR,io);
	await construct_dirlist(ls,MAN_DIR,mandirs,io);await construct_dirlist_from_env(env.MANPATH,ls,MAN_DIR,io);await construct_dirlist(ls,SRC_DIR,srcdirs,io);
	for(let i=0;i<argv.length;i++){
		const arg=argv[i];const arg_i=i;
		if(!arg.startsWith('-')){stdout+=await lookup(arg,ls,want,uflag,use_glob,io);want_resetable=true;continue;}
		for(let j=1;j<arg.length;j++){
			const c=arg[j];switch(c){
				case 'f':opt_f_missing=false;break;
				case 'u':uflag=true;opt_f_missing=false;break;
				case 'B':case 'M':case 'S':{if(j+1<arg.length)return bad('bad usage');i++;const type=c==='B'?BIN_DIR:c==='M'?MAN_DIR:SRC_DIR;ls=free_dirlist(ls,type);i=await construct_dirlist_from_argv(ls,i,argv,type,io);opt_f_missing=true;break;}
				case 'b':case 'm':case 's':{if(want_resetable){want=ALL_DIRS;want_resetable=false;}const type=c==='b'?BIN_DIR:c==='m'?MAN_DIR:SRC_DIR;want=want===ALL_DIRS?type:want|type;opt_f_missing=false;break;}
				case 'l':stdout+=list_dirlist(ls);break;
				case 'g':use_glob=true;break;
				case 'V':return done(version);
				case 'h':return done(usage());
				default:return bad('bad usage');
			}
			if(arg_i<i)break;
		}
	}
	if(opt_f_missing)return bad('option -f is missing',false);return done();
}
