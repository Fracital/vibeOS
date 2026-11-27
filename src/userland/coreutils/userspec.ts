// GNU coreutils 9.7 lib/userspec.c (GPL-3.0-or-later).
// Copyright (C) 1989-1992, 1997-1998, 2000, 2002-2025 Free Software Foundation, Inc.
// Written by David MacKenzie.
export interface UserDatabase {
	getpwnam(name:string):Promise<{uid:number;gid:number}|undefined>;
	getgrnam(name:string):Promise<{gid:number}|undefined>;
	getgrgid(gid:number):Promise<string|undefined>;
}
export interface UserSpec {uid:number;gid:number;username?:string;groupname?:string;warning?:string}
const numeric=(s:string):number|undefined=>/^\s*\+?\d+$/.test(s)&&BigInt(s)<4294967295n?Number(s):undefined;
async function parse_with_separator(spec:string,separator:number,uid:number,gid:number,db:UserDatabase):Promise<UserSpec|string>{
	let u=separator<0?spec:spec.slice(0,separator);
	const g=separator<0?'':spec.slice(separator+1);
	let gname:string|undefined;
	if(u){
		const pwd=u.startsWith('+')?undefined:await db.getpwnam(u);
		if(!pwd){
			if(separator>=0&&!g)return 'invalid spec';
			const tmp=numeric(u);if(tmp===undefined)return 'invalid user';uid=tmp;
		}else{
			uid=pwd.uid;
			if(!g&&separator>=0){gid=pwd.gid;gname=await db.getgrgid(gid)??String(gid);}
		}
	}
	if(g){const grp=g.startsWith('+')?undefined:await db.getgrnam(g);if(!grp){const tmp=numeric(g);if(tmp===undefined)return 'invalid group';gid=tmp;}else gid=grp.gid;gname=g;}
	return {uid,gid,username:u||undefined,groupname:gname};
}
export async function parse_user_spec_warn(spec:string,db:UserDatabase,uid=-1,gid=-1):Promise<UserSpec|string>{
	const colon=spec.indexOf(':');
	const result=await parse_with_separator(spec,colon,uid,gid,db);
	if(colon<0&&typeof result==='string'){
		const dot=spec.indexOf('.');
		if(dot>=0){const fallback=await parse_with_separator(spec,dot,uid,gid,db);if(typeof fallback!=='string')return {...fallback,warning:"warning: '.' should be ':'"};}
	}
	return result;
}
