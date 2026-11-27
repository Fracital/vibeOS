// GNU coreutils 9.7 src/sync.c, Linux path. GPL-3.0-or-later.
// Copyright (C) 1994-2025 Free Software Foundation, Inc.
import {ancillary,type CommandResult} from './common';
import {parseOptions,success,failure,forcedQuote,errorReason} from './standard-options';
export interface SyncFD {getFlags():Promise<number>;setFlags(flags:number):Promise<void>;fsync():Promise<void>;fdatasync():Promise<void>;syncfs():Promise<void>;close():Promise<void>}
export interface SyncIO {open(path:string,flags:number):Promise<SyncFD>;sync():Promise<void>}
const nonblock=2048;
const usage=()=> 'Usage: sync [OPTION] [FILE]...\nSynchronize cached writes to persistent storage\n\nIf one or more files are specified, sync only them,\nor their containing file systems.\n\n  -d, --data             sync only file data, no unneeded metadata\n  -f, --file-system      sync the file systems that contain the files\n'+ancillary('sync');
export async function main(args:readonly string[],io:SyncIO,env:Record<string,string>={}):Promise<CommandResult>{
 let data=false,fs=false;
 const a=parseOptions('sync',args,usage,'Jim Meyering and Giuseppe Scrivano',[{long:'data',short:'d',apply:()=>{data=true;}},{long:'file-system',short:'f',apply:()=>{fs=true;}}],env);
 if(!Array.isArray(a))return a;
 if(data&&fs)return failure('sync','cannot specify both --data and --file-system');
 if(data&&!a.length)return failure('sync','--data needs at least one argument');
 if(!a.length){await io.sync();return success();}
 let stderr='';
 for(const p of a){
  const diag=(m:string,e:unknown)=>{stderr+='sync: '+m+' '+forcedQuote(p)+': '+errorReason(e)+'\n';};
  let fd:SyncFD;
  try{fd=await io.open(p,nonblock);}catch(e){try{fd=await io.open(p,nonblock|1);}catch{diag('error opening',e);continue;}}
  let reset=true;try{await fd.setFlags((await fd.getFlags())&~nonblock);}catch(e){diag("couldn't reset non-blocking mode",e);reset=false;}
  if(reset)try{await (data?fd.fdatasync():fs?fd.syncfs():fd.fsync());}catch(e){diag('error syncing',e);}
  try{await fd.close();}catch(e){diag('failed to close',e);}
 }
 return {stdout:'',stderr,status:stderr?1:0};
}
