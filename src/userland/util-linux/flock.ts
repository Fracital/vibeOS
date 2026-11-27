/*   SPDX-License-Identifier: MIT
 *
 *   Copyright 2003-2005 H. Peter Anvin - All Rights Reserved
 *
 *   Permission is hereby granted, free of charge, to any person
 *   obtaining a copy of this software and associated documentation
 *   files (the "Software"), to deal in the Software without
 *   restriction, including without limitation the rights to use,
 *   copy, modify, merge, publish, distribute, sublicense, and/or
 *   sell copies of the Software, and to permit persons to whom
 *   the Software is furnished to do so, subject to the following
 *   conditions:
 *
 *   The above copyright notice and this permission notice shall
 *   be included in all copies or substantial portions of the Software.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
 *   EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
 *   OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 *   NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
 *   HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
 *   WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
 *   FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
 *   OTHER DEALINGS IN THE SOFTWARE.
 */

import type {CommandResult} from '../coreutils/common';
import {bad,ok,errno,getopt,int32,UsageError,type Option} from './getopt';
const usage="\nUsage:\n flock [options] <file>|<directory> <command> [<argument>...]\n flock [options] <file>|<directory> -c <command>\n flock [options] <file descriptor number>\n\nManage file locks from shell scripts.\n\nOptions:\n -s, --shared             get a shared lock\n -x, --exclusive          get an exclusive lock (default)\n -u, --unlock             remove a lock\n -n, --nonblock           fail rather than wait\n -w, --timeout <secs>     wait for a limited amount of time\n -E, --conflict-exit-code <number>  exit code after conflict or timeout\n -o, --close              close file descriptor before running command\n -c, --command <command>  run a single command string through the shell\n -F, --no-fork            execute command without forking\n     --fcntl              use fcntl(F_OFD_SETLK) rather than flock()\n     --verbose            increase verbosity\n\n -h, --help               display this help\n -V, --version            display version\n\nFor more details see flock(1).\n";
export interface FlockIO {
 open(path:string,flags:'read'|'write'|'readwrite',create:boolean):Promise<number>;
 close(fd:number):Promise<void>;
 accessRW(path:string):Promise<boolean>;
 lock(fd:number,api:'flock'|'ofd',type:'shared'|'exclusive'|'unlock',nonblocking:boolean,deadline:number|null):Promise<void>;
 now():number;
 run(argv:string[],fd:number,closeInChild:boolean,noFork:boolean):Promise<CommandResult>;
}
export async function main(argv:readonly string[],io:FlockIO,env:Record<string,string>={}):Promise<CommandResult>{
 const fail=(msg:string,help=false,code=64)=>bad('flock',msg,help,code);
 if(!argv.length)return fail('not enough arguments',true);
 let type:'shared'|'exclusive'|'unlock'='exclusive',api:'flock'|'ofd'='flock',nb=false,close=false,noFork=false,verbose=false,timeout:number|null=null,conflict=1,args:string[]=[];
 try{const it=getopt(argv,[{short:'s',long:'shared'},{short:'x',long:'exclusive'},{short:'e',long:'exclusive'},{short:'u',long:'unlock'},{short:'n',long:'nonblocking'},{short:'n',long:'nb'},{short:'w',long:'timeout',arg:'required'},{short:'w',long:'wait',arg:'required'},{short:'E',long:'conflict-exit-code',arg:'required'},{short:'o',long:'close'},{short:'F',long:'no-fork'},{short:'verbose',long:'verbose'},{short:'fcntl',long:'fcntl'}]);
  for(;;){const n=it.next();if(n.done){args=n.value;break;}const {option:o,value:v}=n.value;
   switch(o){case 'h':return ok(usage);case 'V':return ok('flock from util-linux 2.41.5\n');case 's':type='shared';break;case 'e':case 'x':type='exclusive';break;case 'u':type='unlock';break;case 'n':nb=true;break;case 'o':close=true;break;case 'F':noFork=true;break;case 'verbose':verbose=true;break;case 'fcntl':api='ofd';break;case 'E':conflict=int32(v,'invalid exit code');if(conflict<0||conflict>255)return fail('exit code out of range (expected 0 to 255)');break;case 'w':if(!/^[ \t]*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(v)||!Number.isFinite(Number(v)))return fail("invalid timeout value: '"+v+"'");timeout=Number(v)*1000;if(timeout===0){nb=true;timeout=null;}break;}
  }
 }catch(e){if(e instanceof UsageError)return fail(e.message,e.help);throw e;}
 if(noFork&&close)return fail('the --no-fork and --close options are incompatible');
 if(!args.length)return fail('requires file descriptor, file or directory');
 let fd=-1,path:string|null=null,cmd:string[]|null=null,flags:'read'|'write'|'readwrite'=api==='ofd'&&type==='exclusive'?'write':'read';
 const r=ok();
 const open=async()=>{try{return await io.open(path!,flags,true);}catch(e){if(errno(e)==='Is a directory'){flags='read';return io.open(path!,flags,false);}throw e;}};
 if(args.length>1){
  path=args[0];cmd=args.slice(1);
  if(cmd[0]==='-c'||cmd[0]==='--command'){if(cmd.length!==2)return fail(cmd[0]+' requires exactly one command argument');cmd=[env.SHELL||'/bin/sh','-c',cmd[1]];}
  try{fd=await open();}catch(e){const reason=errno(e);return fail('cannot open lock file '+path+': '+reason,false,['Cannot allocate memory','Too many open files','Too many open files in system'].includes(reason)?71:['Read-only file system','No space left on device'].includes(reason)?73:66);}
 }else try{fd=int32(args[0],'bad file descriptor');}catch(e){return fail((e as Error).message);}
 const start=io.now(),deadline=timeout===null?null:start+timeout;
 try{
  for(;;)try{await io.lock(fd,api,type,nb,deadline);break;}catch(e){
   const code=(e as {code?:string}).code??(e instanceof Error?e.message:String(e));
   if(['EAGAIN','EWOULDBLOCK','EACCES','ETIMEDOUT'].includes(code)||code==='EINTR'&&deadline!==null&&io.now()>=deadline){
    r.status=conflict;if(verbose)r.stderr='flock: '+(code==='ETIMEDOUT'||code==='EINTR'?'timeout while waiting to get lock':'failed to get lock')+'\n';return r;
   }
   if(code==='EINTR')continue;
   if(['EIO','EBADF'].includes(code)&&flags!=='readwrite'&&type!=='shared'&&path&&await io.accessRW(path)){await io.close(fd);flags='readwrite';fd=await open();continue;}
   return fail((path??String(fd))+': '+errno(e),false,['ENOLCK','ENOMEM'].includes(code)?71:65);
  }
  if(verbose)r.stdout+='flock: getting lock took '+((io.now()-start)/1000).toFixed(6)+' seconds\n';
  if(cmd){if(verbose)r.stdout+='flock: executing '+cmd[0]+'\n';try{const result=await io.run(cmd,fd,close,noFork);return {...result,stdout:r.stdout+result.stdout,stderr:r.stderr+result.stderr};}catch(e){return {...r,stderr:'flock: failed to execute '+cmd[0]+': '+errno(e)+'\n',status:errno(e)==='Cannot allocate memory'?71:69};}}
  return r;
 }finally{if(path!==null&&!noFork)await io.close(fd);}
}
