// BusyBox 1.37.0 libbb/parse_mode.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III.
import { umask } from '../runtime/libc.ts';
const who_mask=[0o7777,0o4700,0o2070,0o007];
const perm_mask=[0o444,0o222,0o111,0o111,0o6000,0o1000];

export function bb_parse_mode(s:string,current_mode:number):number{
	if(/^[0-7]/.test(s)){
		if(!/^[0-7]+$/.test(s))return -1;
		const n=Number.parseInt(s,8);
		return n<=0o7777?n:-1;
	}
	let new_mode=current_mode,i=0;
	while(i<s.length){
		if(s[i]===','){i++;continue;}
		let wholist=0;
		while(i<s.length){
			const idx='augo'.indexOf(s[i]);
			if(idx<0)break;
			wholist|=who_mask[idx];
			if(++i===s.length)return -1;
		}
		do{
			const op=s[i++];
			if(op==='=')new_mode&=~(wholist||0o7777);
			else if(op!=='+'&&op!=='-')return -1;
			let permlist=0;
			const copy=i<s.length?'augo'.indexOf(s[i]):-1;
			if(copy>0){
				permlist=who_mask[copy]&0o777&new_mode;
				for(let j=0;j<3;j++)if(permlist&perm_mask[j])permlist|=perm_mask[j];
				i++;
			}else{
				while(i<s.length){
					const idx='rwxXst'.indexOf(s[i]);
					if(idx<0)break;
					if(idx!==3||(new_mode&(0o040000|0o111)))permlist|=perm_mask[idx];
					i++;
				}
			}
			if(permlist){
				let mask=wholist;
				if(!mask){const old=umask(0);umask(old);mask=~old;}
				permlist&=mask;
				if(op==='-')new_mode&=~permlist;
				else new_mode|=permlist;
			}
		}while(i<s.length&&s[i]!==',');
	}
	return new_mode;
}
