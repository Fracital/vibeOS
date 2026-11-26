// GNU coreutils 9.7 src/chown-core.c (GPL-3.0-or-later).
// Copyright (C) 2000-2025 Free Software Foundation, Inc.
// Extracted from chown.c/chgrp.c and librarified by Jim Meyering.
import type { UserDatabase } from './userspec';
import { quote } from './common';
export type ChangeStatus='succeeded'|'failed'|'retained'|'not-applied';
const q=(s:string)=>quote(s)===s?"'"+s+"'":quote(s);
export interface ChownOption {verbosity:'off'|'changes'|'high';root_dev_ino?:{dev:bigint;ino:bigint};affect_symlink_referent:boolean;recurse:boolean;force_silent:boolean;user_name?:string;group_name?:string}
export function chopt_init():ChownOption{return {verbosity:'off',affect_symlink_referent:true,recurse:false,force_silent:false};}
export interface ChownStat {uid:number;gid:number;mode:number;dev:bigint;ino:bigint}
export interface ChownIO extends UserDatabase {
	getpwuid(uid:number):Promise<string|undefined>;
	stat(path:string):Promise<ChownStat>;
	lstat(path:string):Promise<ChownStat>;
	open(path:string,writing:boolean,directory:boolean):Promise<number>;
	fstat(fd:number):Promise<ChownStat>;
	fchown(fd:number,uid:number,gid:number):Promise<void>;
	close(fd:number):Promise<void>;
}
export async function gid_to_name(gid:number,io:ChownIO):Promise<string>{return await io.getgrgid(gid)??String(gid);}
export async function uid_to_name(uid:number,io:ChownIO):Promise<string>{return await io.getpwuid(uid)??String(uid);}
function user_group_str(user:string|undefined,group:string|undefined):string|undefined{return user!==undefined?(group!==undefined?user+':'+group:user):group;}
export function describe_change(file:string,changed:ChangeStatus,old_user:string|undefined,old_group:string|undefined,user:string|undefined,group:string|undefined):string{
	if(changed==='not-applied')return `neither symbolic link ${q(file)} nor referent has been changed\n`;
	const spec=user_group_str(user,group),old_spec=user_group_str(user!==undefined?old_user:undefined,group!==undefined?old_group:undefined);
	const subject=user!==undefined?'ownership':group!==undefined?'group':'ownership';
	if(changed==='succeeded')return user===undefined&&group===undefined?`no change to ownership of ${q(file)}\n`:`changed ${subject} of ${q(file)} from ${old_spec} to ${spec}\n`;
	if(changed==='failed')return `failed to change ${subject} of ${q(file)}${spec===undefined?'':old_spec!==undefined?` from ${old_spec} to ${spec}`:` to ${spec}`}\n`;
	return `${subject} of ${q(file)} retained${old_spec===undefined?'':' as '+old_spec}\n`;
}
export type RestrictedResult={status:'ok'|'excluded'|'inode-changed'|'ordinary'|'error';error?:unknown};
const errorCode=(e:unknown)=>(e as {code?:string})?.code;
// restricted_chown must never substitute pathname chown after inode change.
export async function restricted_chown(file:string,orig_st:ChownStat,uid:number,gid:number,required_uid:number,required_gid:number,io:ChownIO):Promise<RestrictedResult>{
	if(required_uid===-1&&required_gid===-1)return {status:'ordinary'};
	const type=orig_st.mode&0o170000;
	if(type!==0o100000&&type!==0o040000)return {status:'ordinary'};
	let fd:number;
	try{fd=await io.open(file,false,type===0o040000);}catch(e){
		if(errorCode(e)==='EACCES'&&type===0o100000){try{fd=await io.open(file,true,false);}catch(e2){return errorCode(e2)==='EACCES'?{status:'ordinary'}:{status:'error',error:e2};}}
		else return errorCode(e)==='EACCES'?{status:'ordinary'}:{status:'error',error:e};
	}
	let result:RestrictedResult={status:'ok'};
	try{
		const st=await io.fstat(fd);
		if(st.dev!==orig_st.dev||st.ino!==orig_st.ino)result={status:'inode-changed'};
		else if((required_uid===-1||required_uid===st.uid)&&(required_gid===-1||required_gid===st.gid))await io.fchown(fd,uid,gid);
		else result={status:'excluded'};
	}catch(e){result={status:'error',error:e};}
	try{await io.close(fd);}catch(e){if(result.status==='ok')result={status:'error',error:e};}
	return result;
}

export interface ChownTreeIO extends ChownIO {
	chown(path:string,uid:number,gid:number,follow:boolean):Promise<void>;
	readdir(path:string):Promise<string[]>;
}
export interface ChownDiagnostics {stdout:string;stderr:string;program:string}
export type Traversal='H'|'L'|'P';
const reason=(e:unknown)=>({ENOENT:'No such file or directory',ENOTDIR:'Not a directory',EPERM:'Operation not permitted',EACCES:'Permission denied',ELOOP:'Too many levels of symbolic links',EROFS:'Read-only file system',EINVAL:'Invalid argument',EBADF:'Bad file descriptor'}[errorCode(e)??'']??String((e as Error)?.message??e));
const same=(a:{dev:bigint;ino:bigint},b:{dev:bigint;ino:bigint})=>a.dev===b.dev&&a.ino===b.ino;
const isdir=(s:ChownStat)=>(s.mode&0o170000)===0o040000;
const islink=(s:ChownStat)=>(s.mode&0o170000)===0o120000;

// FTS event semantics; the guest still needs a race-safe fd-relative FTS provider.
async function change_file_owner(file:string,file_stats:ChownStat|undefined,initial_error:unknown,uid:number,gid:number,required_uid:number,required_gid:number,chopt:ChownOption,io:ChownTreeIO,out:ChownDiagnostics):Promise<boolean>{
	let ok=initial_error===undefined,do_chown=false,symlink_changed=true;
	const diag=(message:string)=>{if(!chopt.force_silent)out.stderr+=`${out.program}: ${message}\n`;};
	if(!ok)diag(`cannot access ${q(file)}: ${reason(initial_error)}`);
	else if(file_stats&&chopt.affect_symlink_referent&&islink(file_stats)){
		try{file_stats=await io.stat(file);}catch(e){diag(`cannot dereference ${q(file)}: ${reason(e)}`);ok=false;file_stats=undefined;}
	}
	if(ok&&file_stats)do_chown=(required_uid===-1||required_uid===file_stats.uid)&&(required_gid===-1||required_gid===file_stats.gid);
	if(do_chown){
		let failure:unknown;
		if(!chopt.affect_symlink_referent){try{await io.chown(file,uid,gid,false);}catch(e){if(errorCode(e)==='ENOTSUP'){symlink_changed=false;}else{ok=false;failure=e;}}}
		else{
			const r=await restricted_chown(file,file_stats!,uid,gid,required_uid,required_gid,io);
			if(r.status==='ordinary'){try{await io.chown(file,uid,gid,true);}catch(e){ok=false;failure=e;}}
			else if(r.status==='error'){ok=false;failure=r.error;}
			else if(r.status==='inode-changed'||r.status==='excluded'){do_chown=false;ok=false;}
		}
		if(do_chown&&!ok)diag(`changing ${uid!==-1?'ownership':'group'} of ${q(file)}: ${reason(failure)}`);
	}
	if(chopt.verbosity!=='off'){
		const changed=!!(do_chown&&ok&&symlink_changed&&file_stats&&!((uid===-1||uid===file_stats.uid)&&(gid===-1||gid===file_stats.gid)));
		if(changed||chopt.verbosity==='high'){
			const status=!ok?'failed':!symlink_changed?'not-applied':!changed?'retained':'succeeded';
			out.stdout+=describe_change(file,status,file_stats?await uid_to_name(file_stats.uid,io):undefined,file_stats?await gid_to_name(file_stats.gid,io):undefined,chopt.user_name??(uid!==-1?String(uid):undefined),chopt.group_name??(gid!==-1?String(gid):undefined));
		}
	}
	return ok;
}
export async function chown_files(files:string[],bit_flags:Traversal,uid:number,gid:number,required_uid:number,required_gid:number,chopt:ChownOption,io:ChownTreeIO,out:ChownDiagnostics):Promise<boolean>{
	let ok=true;
	const active:ChownStat[]=[];
	async function visit(file:string,level:number):Promise<void>{
		let st:ChownStat;
		try{st=await io.lstat(file);if(islink(st)&&(bit_flags==='L'||(bit_flags==='H'&&level===0))){try{st=await io.stat(file);}catch{/* FTS_SLNONE */}}}
		catch(e){if(!await change_file_owner(file,undefined,e,uid,gid,required_uid,required_gid,chopt,io,out))ok=false;return;}
		if(chopt.recurse&&isdir(st)){
			if(chopt.root_dev_ino&&same(chopt.root_dev_ino,st)){out.stderr+=`${out.program}: it is dangerous to operate recursively on ${q(file)}\n${out.program}: use --no-preserve-root to override this failsafe\n`;ok=false;return;}
			if(active.some(x=>same(x,st))){ok=false;out.stderr+=`${out.program}: WARNING: Circular directory structure.\nThis almost certainly means that you have a corrupted file system.\nNOTIFY YOUR SYSTEM MANAGER.\nThe following directory is part of the cycle:\n  ${q(file)}\n`;return;}
			active.push(st);
			try{for(const name of await io.readdir(file))if(name!=='.'&&name!=='..')await visit(file.replace(/\/$/,'')+'/'+name,level+1);}
			catch(e){if(!chopt.force_silent)out.stderr+=`${out.program}: cannot read directory ${q(file)}: ${reason(e)}\n`;ok=false;active.pop();return;}
			active.pop();
		}
		if(!await change_file_owner(file,st,undefined,uid,gid,required_uid,required_gid,chopt,io,out))ok=false;
	}
	for(const file of files)await visit(file,0);
	return ok;
}
