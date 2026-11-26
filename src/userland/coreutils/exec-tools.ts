// GNU coreutils 9.7 src/{nice,nohup,stdbuf}.c. GPL-3.0-or-later.
// Copyright (C) 1992-2025 Free Software Foundation, Inc.
import {commandUsage} from '../command-usage';
import {forcedQuote,errorReason,errorCode,success} from './standard-options';
import type {CommandResult} from './common';
export type ExecName='nice'|'nohup'|'stdbuf';
export interface ExecPlan {argv:string[]; nice?:number; ignoreHangup?:boolean; stdinNull?:boolean; stdoutAppend?:string; stderrToStdout?:boolean; buffer?:Record<string,string>}
export interface ExecIO {
 getpriority():Promise<number>;
 setpriority(n:number):Promise<void>;
 // Exec must preserve process identity, inherited descriptors and dispositions.
 exec?(plan:ExecPlan):Promise<CommandResult>;
 tty?(fd:number):Promise<boolean>;
 append?(path:string,mode:number):Promise<void>;
}
const q=forcedQuote;
const fail=(name:ExecName,msg:string,help=false,status=125):CommandResult=>({stdout:'',stderr:name+': '+msg+'\n'+(help?"Try '"+name+" --help' for more information.\n":''),status});
const size=(s:string):string|undefined=>{const m=/^(\d+)([KMGTPEZYRQ](?:i?B)?|[k])?$/.exec(s);if(!m)return;const n=BigInt(m[1])*(m[2]?BigInt(m[2].endsWith('B')&&!m[2].endsWith('iB')?1000:1024)**BigInt('KMGTPEZYRQ'.indexOf(m[2][0].toUpperCase())+1):1n);return n<=18446744073709551615n?n.toString():undefined;};
export async function main(name:ExecName,args:string[],io:ExecIO,env:Record<string,string>={}):Promise<CommandResult>{
 const failure=(msg:string,help=false,status=125)=>fail(name,msg,help,status);
 let i=0,adjust:string|undefined;const buffer:Record<string,string>={};
 for(;i<args.length;i++){
  const a=args[i];if(a==='--'){i++;break;}if(a==='-'||!a.startsWith('-'))break;
  if(a==='--help'||a==='--version')return success(commandUsage[name][a==='--help'?'help':'version']);
  if(name==='nice'&&/^-[+-]?\d+$/.test(a)){adjust=a.slice(1);continue;}
  let opt:string|undefined,value:string|undefined;
  const longs=name==='nice'?{adjustment:'n'}:name==='stdbuf'?{input:'i',output:'o',error:'e'}:{};
  if(a.startsWith('--')){const [key,...v]=a.slice(2).split('=');const match=Object.keys(longs).filter(k=>k.startsWith(key));opt=match.length===1?(longs as Record<string,string>)[match[0]]:undefined;value=v.length?v.join('='):undefined;}
  else {opt=a[1];value=a.slice(2)||undefined;}
  if(!opt||!(name==='nice'?'n':name==='stdbuf'?'ioe':'').includes(opt))return failure(a.startsWith('--')?'unrecognized option '+q(a):"invalid option -- '"+a[1]+"'",true,name==='nohup'&&env.POSIXLY_CORRECT!==undefined?127:125);
  if(value===undefined)value=args[++i];if(value===undefined)return failure(a.startsWith('--')?'option '+q(a)+' requires an argument':"option requires an argument -- '"+opt+"'",true);
  if(name==='nice')adjust=value;
  else {if(opt==='i'&&value==='L')return failure('line buffering stdin is meaningless',true);const n=value==='L'?'L':size(value);if(n===undefined)return failure('invalid mode '+q(value));buffer['_STDBUF_'+opt.toUpperCase()]=n;}
 }
 const argv=args.slice(i);
 if(name==='nice'){
  if(adjust!==undefined&&!/^[+-]?\d+$/.test(adjust))return failure('invalid adjustment '+q(adjust));
  if(!argv.length&&adjust!==undefined)return failure('a command must be given with an adjustment',true);
  if(!argv.length){try{return success(String(await io.getpriority())+'\n');}catch(e){return failure('cannot get niceness: '+errorReason(e));}}
  if(!io.exec)return failure('exec-in-place provider unavailable');
  let delta=adjust===undefined?10:Number(adjust);delta=Math.max(-39,Math.min(39,delta));
  let warn='';try{await io.setpriority(Math.max(-20,Math.min(19,await io.getpriority()+delta)));}catch(e){const r=failure('cannot set niceness: '+errorReason(e));if(!['EPERM','EACCES'].includes(errorCode(e)))return r;warn=r.stderr;}
  try{const r=await io.exec({argv});return {...r,stderr:warn+r.stderr};}catch(e){const r=failure(q(argv[0])+': '+errorReason(e),false,errorCode(e)==='ENOENT'?127:126);return {...r,stderr:warn+r.stderr};}
 }
 const failStatus=name==='nohup'&&env.POSIXLY_CORRECT!==undefined?127:125;
 if(!argv.length)return failure('missing operand',true,failStatus);
 if(name==='stdbuf'&&!Object.keys(buffer).length)return failure('you must specify a buffering mode option',true);
 if(!io.exec)return failure(name==='stdbuf'?"failed to find 'libstdbuf.so'":'inherited exec and hangup disposition provider unavailable',false,failStatus);
 const plan:ExecPlan={argv};let warn='';
 if(name==='stdbuf')plan.buffer=buffer;
 else {
  plan.ignoreHangup=true;
  plan.stdinNull=await io.tty?.(0)??false;const out=await io.tty?.(1)??false,err=await io.tty?.(2)??false;
  if(out){let path='nohup.out';try{await io.append!(path,0o600);}catch(e){if(!env.HOME)return failure('failed to open '+q(path)+': '+errorReason(e),false,failStatus);path=env.HOME+'/nohup.out';try{await io.append!(path,0o600);}catch(e){return failure('failed to open '+q(path)+': '+errorReason(e),false,failStatus);}}plan.stdoutAppend=path;warn='nohup: '+(plan.stdinNull?'ignoring input and ':'')+'appending output to '+q(path)+'\n';}
  else if(plan.stdinNull||err)warn='nohup: '+(plan.stdinNull?'ignoring input':'')+(plan.stdinNull&&err?' and ':'')+(err?'redirecting stderr to stdout':'')+'\n';
  plan.stderrToStdout=err;
 }
 try{const r=await io.exec(plan);return {...r,stderr:warn+r.stderr};}catch(e){const r=failure('failed to run command '+q(argv[0])+': '+errorReason(e),false,errorCode(e)==='ENOENT'?127:126);return {...r,stderr:warn+r.stderr};}
}
