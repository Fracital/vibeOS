// util-linux 2.41.5 sys-utils/setsid.c. Public domain.
// Rick Sladkey, Arkadiusz Miskiewicz, John Fremlin, Daniel Kahn Gillmor.
import type { CommandResult } from '../coreutils/common';
import {bad,ok,errno,getopt,int32,UsageError} from './getopt';
const usage="\nUsage:\n setsid [options] <program> [<argument>...]\n\nRun a program in a new session.\n\nOptions:\n -c, --ctty     set the controlling terminal to the current one\n -f, --fork     always fork\n -w, --wait     wait program to exit, and use the same return\n -h, --help     display this help\n -V, --version  display version\n\nFor more details see setsid(1).\n";
// A fork provider must run the callback in a child, not in the parent.
export interface SetsidIO{
 pid():number;pgrp():number;
 fork(child:()=>Promise<CommandResult>,wait:boolean):Promise<CommandResult>;
 setsid():Promise<void>;ctty():Promise<void>;exec(argv:string[]):Promise<CommandResult>;
}
export async function main(argv:readonly string[],io:SetsidIO):Promise<CommandResult>{
 let ctty=false,force=false,wait=false,args:string[]=[];
 try{const it=getopt(argv,[{short:'c',long:'ctty'},{short:'f',long:'fork'},{short:'w',long:'wait'}]);for(;;){const n=it.next();if(n.done){args=n.value;break;}switch(n.value.option){
  case 'h':return ok(usage);case 'V':return ok('setsid from util-linux 2.41.5\n');case 'c':ctty=true;break;case 'f':force=true;break;case 'w':wait=true;break;
 }}}catch(e){if(e instanceof UsageError)return bad('setsid',e.message,e.help);throw e;}
 if(!args.length)return bad('setsid','no command specified',true);
 const child=async()=>{
  try{await io.setsid();}catch(e){return bad('setsid','setsid failed: '+errno(e));}
  if(ctty)try{await io.ctty();}catch(e){return bad('setsid','failed to set the controlling terminal: '+errno(e));}
  try{return await io.exec(args);}catch(e){return bad('setsid','failed to execute '+args[0]+': '+errno(e),false,errno(e)==='No such file or directory'?127:126);}
 };
 if(force||io.pgrp()===io.pid())try{return await io.fork(child,wait);}catch(e){return bad('setsid','fork: '+errno(e));}
 return child();
}
