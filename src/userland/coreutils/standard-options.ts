// GNU coreutils 9.7 lib/long-options.c and common getopt boundary.
// Copyright (C) 1993-2025 Free Software Foundation, Inc. GPL-3.0-or-later.
import {version,type CommandResult} from './common';
export const forcedQuote=(s:string)=>/^[a-zA-Z0-9_./:+,=@%~-]+$/.test(s)?"'"+s+"'":quoteOther(s);
import {quote as quoteOther,reasons} from './common';
export const errorCode=(e:unknown)=>(e as {code?:string}).code??'EIO';
export const errorReason=(e:unknown)=>({...reasons,EEXIST:'File exists',EISDIR:'Is a directory',EXDEV:'Invalid cross-device link',EROFS:'Read-only file system',EBADF:'Bad file descriptor',ENOSPC:'No space left on device',EPIPE:'Broken pipe'}[errorCode(e)]??String((e as Error).message??e));
export const success=(stdout=''):CommandResult=>({stdout,stderr:'',status:0});
export const failure=(name:string,msg:string,help=false):CommandResult=>({stdout:'',stderr:name+': '+msg+'\n'+(help?"Try '"+name+" --help' for more information.\n":''),status:1});
export type Spec={long:string;short?:string;shortArg?:'required'|'optional';hidden?:boolean;arg?:'required'|'optional';apply:(arg?:string)=>void};
export function parseOptions(name:string,args:readonly string[],usage:()=>string,author:string,specs:Spec[],env:Record<string,string>={}):string[]|CommandResult{
 const operands:string[]=[];
 const opts:Spec[]=[...specs,{long:'help',apply:()=>{}},...(!specs.some(s=>s.long==='version')?[{long:'version',apply:()=>{}}]:[])];
 const fail=(s:string)=>failure(name,s,true);
 for(let i=0;i<args.length;i++){
  const a=args[i];
  if(a==='--'){operands.push(...args.slice(i+1));break;}
  if(a==='-'||!a.startsWith('-')){operands.push(a);if(env.POSIXLY_CORRECT!==undefined){operands.push(...args.slice(i+1));break;}continue;}
  if(a.startsWith('--')){
   const eq=a.indexOf('='),key=a.slice(2,eq<0?undefined:eq);
   const matching=opts.filter(o=>!o.hidden&&o.long.startsWith(key)),o=matching.find(o=>o.long===key)??(matching.length===1?matching[0]:undefined);
   if(!o)return fail(matching.length?"option '"+a+"' is ambiguous; possibilities: "+matching.map(o=>"'--"+o.long+"'").join(' '):"unrecognized option '"+a+"'");
   if(!o.arg&&eq>=0)return fail("option '--"+o.long+"' doesn't allow an argument");
   let value=eq>=0?a.slice(eq+1):undefined;
   if(o.arg==='required'&&value===undefined){if(++i>=args.length)return fail("option '--"+o.long+"' requires an argument");value=args[i];}
   if(o.long==='help')return success(usage());
   if(o.long==='version')return success(version(name,author));
   o.apply(value);
  }else for(let j=1;j<a.length;j++){
   const o=opts.find(o=>o.short===a[j]);if(!o)return fail("invalid option -- '"+a[j]+"'");
   let value:string|undefined;
   const kind=o.shortArg??o.arg;if(kind){value=a.slice(j+1)||undefined;if(kind==='required'&&value===undefined){if(++i>=args.length)return fail("option requires an argument -- '"+a[j]+"'");value=args[i];}j=a.length;}
   if(o.long==='version')return success(version(name,author));
   o.apply(value);
  }
 }
 return operands;
}
