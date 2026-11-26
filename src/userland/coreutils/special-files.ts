// GNU coreutils 9.7 src/{mkfifo,mknod}.c and lib/modechange.c.
// Copyright (C) 1990-2025 Free Software Foundation, Inc. GPL-3.0-or-later.
import {commandUsage} from '../command-usage';
import {parseOptions,forcedQuote,errorReason,success,failure} from './standard-options';
import type {CommandResult} from './common';
export type SpecialName='mkfifo'|'mknod';
export interface SpecialIO {umask():Promise<number>; create(path:string,type:'p'|'b'|'c',mode:number,major:bigint,minor:bigint,context?:string):Promise<void>}
export function modeBits(s:string,initial=0o666):number|undefined{
 if(/^[0-7]+$/.test(s)){const n=Number.parseInt(s,8);return n<=0o7777?n:undefined;}
 let mode=initial;
 for(const clause of s.split(',')){
  const m=/^([ugoa]*)([+=-].*)$/.exec(clause);if(!m)return;
  const who=m[1].replace(/a/g,'ugo')||'ugo';const mask=[...who].reduce((n,c)=>n|({u:0o4700,g:0o2070,o:0o1007}[c]??0),0);
  let rest=m[2];while(rest){const x=/^([+=-])([rwxXst]*|[ugo])/.exec(rest);if(!x||!x[0].length)return;rest=rest.slice(x[0].length);let bits=0;
   for(const c of who){const shift=c==='u'?6:c==='g'?3:0;for(const a of x[2]){if(a==='r')bits|=4<<shift;else if(a==='w')bits|=2<<shift;else if(a==='x'||a==='X'&&(mode&0o111))bits|=1<<shift;else if(a==='s')bits|=c==='u'?0o4000:c==='g'?0o2000:0;else if(a==='t')bits|=0o1000;else if('ugo'.includes(a))bits|=((mode>>(a==='u'?6:a==='g'?3:0))&7)<<shift;}}
   bits&=mask;mode=x[1]==='='?(mode&~mask)|bits:x[1]==='+'?mode|bits:mode&~bits;
  }
 }
 return mode;
}
const devnum=(s:string):bigint|undefined=>{try{if(!/^(?:0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)$/.test(s))return;const n=BigInt(/^0[0-7]+$/.test(s)?'0o'+s.slice(1):s);return n<=4294967295n?n:undefined;}catch{return;}};
export async function main(name:SpecialName,args:string[],io:SpecialIO,env:Record<string,string>={}):Promise<CommandResult>{
 if(args.length===1&&args[0]==='--version')return success(commandUsage[name].version);
 let mode:string|undefined,context:string|undefined;
 const a=parseOptions(name,args,()=>commandUsage[name].help,'',[
 {long:'mode',short:'m',arg:'required',apply:v=>mode=v},
 {long:'context',short:'Z',arg:'optional',apply:v=>context=v??''},
 ],env);if(!Array.isArray(a))return a;
 if(!a.length)return failure(name,'missing operand',true);
 let bits=mode===undefined?undefined:modeBits(mode);if(mode!==undefined&&bits===undefined)return failure(name,'invalid mode');if(bits!==undefined&&bits&~0o777)return failure(name,'mode must specify only file permission bits');
 let type:'p'|'b'|'c'='p',major=0n,minor=0n;let paths=a;
 if(name==='mknod'){
  if(a.length===1)return failure(name,'missing operand after '+forcedQuote(a[0]),true);
  const c=a[1][0];if(c!=='p'&&a.length<4)return failure(name,'missing operand after '+forcedQuote(a.at(-1)!)+(a.length===2?'\nSpecial files require major and minor device numbers.':''),true);
  if(!['p','b','c','u'].includes(c))return failure(name,'invalid device type '+forcedQuote(a[1]),true);
  type=c==='u'?'c':c as typeof type;const n=type==='p'?2:4;if(a.length>n)return failure(name,'extra operand '+forcedQuote(a[n]),true);
  if(type!=='p'){const m=devnum(a[2]),l=devnum(a[3]);if(m===undefined)return failure(name,'invalid major device number '+forcedQuote(a[2]));if(l===undefined)return failure(name,'invalid minor device number '+forcedQuote(a[3]));major=m;minor=l;}
  paths=[a[0]];
 }
 bits??=0o666&~await io.umask();
 let stderr='';for(const path of paths){try{await io.create(path,type,bits,major,minor,context);}catch(e){stderr+=name+': cannot create '+(type==='p'&&name==='mkfifo'?'fifo ':'special file ')+forcedQuote(path)+': '+errorReason(e)+'\n';}}
 return {stdout:'',stderr,status:stderr?1:0};
}
