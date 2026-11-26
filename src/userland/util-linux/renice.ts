/*
 * SPDX-License-Identifier: BSD-4-Clause-UC
 *
 * Copyright (c) 1983, 1989, 1993
 *	The Regents of the University of California.  All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions
 * are met:
 * 1. Redistributions of source code must retain the above copyright
 *    notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright
 *    notice, this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. All advertising materials mentioning features or use of this software
 *    must display the following acknowledgement:
 *	This product includes software developed by the University of
 *	California, Berkeley and its contributors.
 * 4. Neither the name of the University nor the names of its contributors
 *    may be used to endorse or promote products derived from this software
 *    without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE REGENTS AND CONTRIBUTORS ``AS IS'' AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
 * ARE DISCLAIMED.  IN NO EVENT SHALL THE REGENTS OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
 * LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY
 * OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF
 * SUCH DAMAGE.
 */

 /* 1999-02-22 Arkadiusz Mi\u015bkiewicz <misiek@pld.ORG.PL>
  * - added Native Language Support
  */

// util-linux 2.41.5 sys-utils/renice.c
import { reasons, type CommandResult } from '../coreutils/common';
export interface ReniceIO {
 getpriority(which:number,who:number):Promise<number>;
 setpriority(which:number,who:number,priority:number):Promise<void>;
 getpwnam(name:string):Promise<number|null>;
}
const idtype=['process ID','process group ID','user ID'];
const usage="\nUsage:\n renice [-n|--priority|--relative] <priority> [-p|--pid] <pid>...\n renice [-n|--priority|--relative] <priority>  -g|--pgrp <pgid>...\n renice [-n|--priority|--relative] <priority>  -u|--user <user>...\n\nAlter the priority of running processes.\n\nOptions:\n -n <num>               specify the nice value;\n                          if POSIXLY_CORRECT flag is set in environment,\n                          then the priority is 'relative' to current\n                          process priority; otherwise it is 'absolute'\n --priority <num>       specify the 'absolute' nice value\n --relative <num>       specify the 'relative' nice value\n -p, --pid              interpret arguments as process ID (default)\n -g, --pgrp             interpret arguments as process group ID\n -u, --user             interpret arguments as username or user ID\n\n -h, --help             display this help\n -V, --version          display version\n\nFor more details see renice(1).\n";
function strtol(s:string):number|null {
 if(s==='')return 0;
 if(!/^[ \t\n\r\v\f]*[+-]?[0-9]+$/.test(s))return null;
 const n=BigInt(s.trim()), min=-(1n<<63n),max=(1n<<63n)-1n;
 return Number(BigInt.asIntN(32,n<min?min:n>max?max:n));
}
const errno=(e:unknown):string=>{
 const code=(e as {code?:string})?.code??(e instanceof Error?e.message:String(e));
 return ({...reasons,ESRCH:'No such process',ENOSYS:'Function not implemented'} as Record<string,string>)[code]??code;
};
async function donice(which:number,who:number,prio:number,relative:boolean,io:ReniceIO):Promise<CommandResult>{
 const r:CommandResult={stdout:'',stderr:'',status:1};
 const label=who+' ('+idtype[which]+')';
 let oldprio:number;
 try{oldprio=await io.getpriority(which,who);}catch(e){r.stderr='renice: failed to get priority for '+label+': '+errno(e)+'\n';return r;}
 try{await io.setpriority(which,who,relative?(oldprio+prio)|0:prio);}catch(e){r.stderr='renice: failed to set priority for '+label+': '+errno(e)+'\n';return r;}
 try{const newprio=await io.getpriority(which,who);r.stdout=label+' old priority '+oldprio+', new priority '+newprio+'\n';r.status=0;}catch(e){r.stderr='renice: failed to get priority for '+label+': '+errno(e)+'\n';}
 return r;
}
export async function main(argv:readonly string[],io:ReniceIO,env:Record<string,string>={}):Promise<CommandResult>{
 const r:CommandResult={stdout:'',stderr:'',status:0};
 const bad=(s:string):CommandResult=>({stdout:'',stderr:'renice: '+s+"\nTry 'renice --help' for more information.\n",status:1});
 if(argv.length===1){if(['-h','--help'].includes(argv[0]))return {...r,stdout:usage};if(['-v','-V','--version'].includes(argv[0]))return {...r,stdout:'renice from util-linux 2.41.5\n'};}
 let i=0,relative=false,which=0;
 if(argv[0]==='-n'){relative=Object.hasOwn(env,'POSIXLY_CORRECT');i++;}else if(argv[0]==='--relative'){relative=true;i++;}else if(argv[0]==='--priority')i++;
 if(argv.length-i<2)return bad('not enough arguments');
 const prio=strtol(argv[i++]);if(prio===null)return bad("invalid priority '"+argv[i-1]+"'");
 for(;i<argv.length;i++){
  const arg=argv[i];if(['-g','--pgrp'].includes(arg)){which=1;continue;}if(['-u','--user'].includes(arg)){which=2;continue;}if(['-p','--pid'].includes(arg)){which=0;continue;}
  let who:number|null;
  if(which===2){who=await io.getpwnam(arg);if(who===null)who=strtol(arg);}else who=strtol(arg);
  if(who===null||who<0){r.stderr+='renice: '+(which===2?'unknown user '+arg:'bad '+idtype[which]+' value: '+arg)+'\n';r.status=1;continue;}
  const result=await donice(which,who,prio,relative,io);r.stdout+=result.stdout;r.stderr+=result.stderr;r.status|=result.status;
 }
 return r;
}
