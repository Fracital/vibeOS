// GNU coreutils 9.7 src/mktemp.c. GPL-3.0-or-later.
// Copyright (C) 2007-2025 Free Software Foundation, Inc.
import {ancillary,type CommandResult} from './common';
import {parseOptions,success,failure,forcedQuote,errorCode,errorReason} from './standard-options';
import {tryTempname} from './tempname';
export interface MktempIO {
 random64():bigint;
 createExclusive(path:string,mode:number):Promise<{close():Promise<void>}>;
 mkdir(path:string,mode:number):Promise<void>;
 lstat(path:string):Promise<unknown>;
 remove(path:string,directory:boolean):Promise<void>;
 // Includes the output flush/close error boundary; caller owns real stdout.
 writeName(pathWithNewline:string):Promise<void>;
}
const usage=()=> 'Usage: mktemp [OPTION]... [TEMPLATE]\nCreate a temporary file or directory, safely, and print its name.\nTEMPLATE must contain at least 3 consecutive \'X\'s in last component.\nIf TEMPLATE is not specified, use tmp.XXXXXXXXXX, and --tmpdir is implied.\nFiles are created u+rw, and directories u+rwx, minus umask restrictions.\n\n  -d, --directory     create a directory, not a file\n  -u, --dry-run       do not create anything; merely print a name (unsafe)\n  -q, --quiet         suppress diagnostics about file/dir-creation failure\n      --suffix=SUFF   append SUFF to TEMPLATE; SUFF must not contain a slash.\n                        This option is implied if TEMPLATE does not end in X\n  -p DIR, --tmpdir[=DIR]  interpret TEMPLATE relative to DIR; if DIR is not\n                        specified, use $TMPDIR if set, else /tmp.  With\n                        this option, TEMPLATE must not be an absolute name;\n                        unlike with -t, TEMPLATE may contain slashes, but\n                        mktemp creates only the final component\n  -t                  interpret TEMPLATE as a single file name component,\n                        relative to a directory: $TMPDIR, if set; else the\n                        directory specified via -p; else /tmp [deprecated]\n'+ancillary('mktemp');
export async function main(args:readonly string[],io:MktempIO,env:Record<string,string>={}):Promise<CommandResult>{
 let directory=false,dry=false,quiet=false,useDir=false,t=false,dir:string|undefined,suffix:string|undefined;
 // getopt gives --tmpdir an optional argument, but -p a required argument.
 const a=parseOptions('mktemp',args,usage,'Jim Meyering and Eric Blake',[
 {long:'directory',short:'d',apply:()=>{directory=true;}},{long:'quiet',short:'q',apply:()=>{quiet=true;}},{long:'dry-run',short:'u',apply:()=>{dry=true;}},
 {long:'suffix',arg:'required',apply:v=>{suffix=v;}},{long:'tmpdir',short:'p',shortArg:'required',arg:'optional',apply:v=>{dir=v;useDir=true;}},
 {long:'version',short:'V',apply:()=>{}},{long:'deprecated-t',hidden:true,short:'t',apply:()=>{t=useDir=true;}}
 ],env);
 if(!Array.isArray(a))return a;
 if(a.length>1)return failure('mktemp','too many templates',true);
 let template=a[0]??'tmp.XXXXXXXXXX';if(!a.length)useDir=true;
 const original=template;
 if(suffix!==undefined){if(!template.endsWith('X'))return failure('mktemp','with --suffix, template '+forcedQuote(template)+' must end in X');template+=suffix;}
 else {const x=template.lastIndexOf('X');suffix=x<0?'':template.slice(x+1);}
 if(suffix.includes('/'))return failure('mktemp','invalid suffix '+forcedQuote(suffix)+', contains directory separator');
 const xCount=(template.slice(0,template.length-suffix.length).match(/X+$/)?.[0].length??0);
 if(xCount<3)return failure('mktemp',"too few X's in template "+forcedQuote(original));
 if(useDir){
  if(t&&template.includes('/'))return failure('mktemp','invalid template, '+forcedQuote(template)+', contains directory separator');
  if(!t&&template.startsWith('/'))return failure('mktemp','invalid template, '+forcedQuote(template)+'; with --tmpdir, it may not be absolute');
  const base=(t?(env.TMPDIR||dir):(dir||env.TMPDIR))||'/tmp';template=base.replace(/\/+$/,'')+'/'+template;
 }
 let name:string,created:Awaited<ReturnType<MktempIO['createExclusive']>>|undefined;
 try{
  name=await tryTempname(template,suffix.length,xCount,()=>io.random64(),async n=>{
   if(dry){try{await io.lstat(n);}catch(e){if(errorCode(e)==='ENOENT')return;if(errorCode(e)!=='EOVERFLOW')throw e;}throw Object.assign(Error('File exists'),{code:'EEXIST'});}
   if(directory)await io.mkdir(n,0o700);
   else created=await io.createExclusive(n,0o600);
  });
  if(created)await created.close();
 }catch(e){return quiet?{stdout:'',stderr:'',status:1}:failure('mktemp','failed to create '+(directory?'directory':'file')+' via template '+forcedQuote(template)+': '+errorReason(e));}
 try{await io.writeName(name+'\n');return success();}
 catch(e){if(!dry)try{await io.remove(name,directory);}catch{}return quiet?{stdout:'',stderr:'',status:1}:failure('mktemp','write error: '+errorReason(e));}
}
