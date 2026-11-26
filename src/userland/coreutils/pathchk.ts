// GNU coreutils 9.7 src/pathchk.c (GPL-3.0-or-later).
// Copyright (C) 1991-2025 Free Software Foundation, Inc.
import {ancillary,quote,reasons,version,type CommandResult} from './common';
export interface PathchkIO {
 lstat(path:string):Promise<unknown>;
 pathconf(path:string,name:'PATH_MAX'|'NAME_MAX'):Promise<number>;
}
const usage=()=> 'Usage: pathchk [OPTION]... NAME...\nDiagnose invalid or non-portable file names.\n\n  -p                  check for most POSIX systems\n  -P                  check for empty names and leading "-"\n      --portability   check for all POSIX systems (equivalent to -p -P)\n'+ancillary('pathchk');
const enc=new TextEncoder();
const length=(s:string)=>enc.encode(s).length;
const q=(s:string)=>quote(s)===s?"'"+s+"'":quote(s);
const errno=(e:unknown)=>(e as {code?:string}).code??'EIO';
const reason=(e:unknown)=>reasons[errno(e)]??String((e as Error).message??e);
async function validate_file_name(file:string,basic:boolean,extra:boolean,io:PathchkIO):Promise<string|undefined>{
 const filelen=length(file);let exists=false;
 if(extra&&/(^|\/)-/.test(file))return "leading '-' in a component of file name "+q(file);
 if((basic||extra)&&!filelen)return 'empty file name';
 if(basic){
  const invalid=/[^/A-Za-z0-9._-]/.exec(file);
  if(invalid)return 'non-portable character '+q(invalid[0])+' in file name '+q(file);
 }else{
  try{await io.lstat(file);exists=true;}catch(e){if(errno(e)!=='ENOENT'||!filelen)return quote(file)+': '+reason(e);}
 }
 if(basic||!exists&&filelen>=1024){
  const dir=file.startsWith('/')?'/':'.';let maxsize=256;
  if(!basic)try{maxsize=await io.pathconf(dir,'PATH_MAX');}catch(e){return dir+': unable to determine maximum file name length: '+reason(e);}
  if(maxsize<=filelen)return 'limit '+(maxsize-1)+' exceeded by length '+filelen+' of file name '+q(file);
 }
 const components=[...file.matchAll(/[^/]+/g)];
 if(basic||!exists&&components.some(c=>length(c[0])>255)){
  let nameMax=255,known=basic?14:0;
  for(const c of components){
   if(known)nameMax=known;
   else {
    const dir=c.index===0?'.':file.slice(0,c.index);
    try{nameMax=await io.pathconf(dir,'NAME_MAX');if(nameMax<0)nameMax=Number.MAX_SAFE_INTEGER;}
    catch(e){if(errno(e)==='ENOENT')known=nameMax;else return quote(dir)+': '+reason(e);}
   }
   const n=length(c[0]);if(nameMax<n)return 'limit '+nameMax+' exceeded by length '+n+' of file name component '+q(c[0]);
  }
 }
}
export async function main(argv:readonly string[],io:PathchkIO):Promise<CommandResult>{
 let stdout='',stderr='',status=0,basic=false,extra=false,i=0;
 const result=()=>({stdout,stderr,status});
 const diag=(s:string)=>{stderr+='pathchk: '+s+'\n';status=1;};
 const fail=(s:string)=>{diag(s);stderr+="Try 'pathchk --help' for more information.\n";return result();};
 for(;i<argv.length;i++){
  const a=argv[i];if(a==='--'){i++;break;}if(a==='-'||!a.startsWith('-'))break;
  if(a.startsWith('--')){
   const opts=['--portability','--help','--version'],opt=opts.find(o=>o.startsWith(a));
   if(opt==='--help'){stdout=usage();return result();}
   if(opt==='--version'){stdout=version('pathchk','Paul Eggert, David MacKenzie, and Jim Meyering');return result();}
   if(opt==='--portability'){basic=extra=true;continue;}
   return fail("unrecognized option '"+a+"'");
  }
  for(const c of a.slice(1)){if(c==='p')basic=true;else if(c==='P')extra=true;else return fail("invalid option -- '"+c+"'");}
 }
 if(i===argv.length)return fail('missing operand');
 for(;i<argv.length;i++){const error=await validate_file_name(argv[i],basic,extra,io);if(error)diag(error);}
 return result();
}
