// util-linux 2.41.5 term-utils/script.c
import type {CommandResult} from "../coreutils/common";
import {getopt,int32,bad,ok,errno,UsageError} from "./getopt";
const help="\nUsage:\n script [options] [file]\n\nMake a typescript of a terminal session.\n\nOptions:\n -I, --log-in <file>           log stdin to file\n -O, --log-out <file>          log stdout to file (default)\n -B, --log-io <file>           log stdin and stdout to file\n\n -T, --log-timing <file>       log timing information to file\n -t[<file>], --timing[=<file>] deprecated alias to -T (default file is stderr)\n -m, --logging-format <name>   force to 'classic' or 'advanced' format\n\n -a, --append                  append to the log file\n -c, --command <command>       run command rather than interactive shell\n -e, --return                  return exit code of the child process\n -f, --flush                   run flush after each write\n     --force                   use output file even when it is a link\n -E, --echo <when>             echo input in session (auto, always or never)\n -o, --output-limit <size>     terminate if output files exceed size\n -q, --quiet                   be quiet\n\n -h, --help                    display this help\n -V, --version                 display version\n\nArguments:\n Values for <size> may be followed by a suffix: KiB, MiB,\n GiB, TiB, PiB, EiB, ZiB, or YiB (where the \"iB\" is optional).\n\nFor more details see script(1).\n";
export interface ScriptLog{write(bytes:Uint8Array):Promise<void>;flush():Promise<void>;close():Promise<void>}
export interface ScriptTerminal{type:string;name:string|null;rows:number;columns:number}
export interface ScriptSession{
 run(argv:string[],echo:'auto'|'always'|'never',event:(type:'I'|'O'|'S',data:Uint8Array|string)=>Promise<void>,signal:AbortSignal):Promise<number>;
}
export interface ScriptIO{
 now():Date;monotonic():number;
 terminal():Promise<ScriptTerminal|null>;
 isLink(path:string):Promise<boolean>;
 open(path:string,append:boolean):Promise<ScriptLog>;
 session():Promise<ScriptSession>;
 write(data:Uint8Array|string):Promise<void>;
 error(data:Uint8Array|string):Promise<void>;
 signal?:AbortSignal;
}
const encoder=new TextEncoder();
function timestamp(d:Date){const p=(n:number)=>String(n).padStart(2,'0'),z=-d.getTimezoneOffset();return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+[d.getHours(),d.getMinutes(),d.getSeconds()].map(p).join(':')+(z<0?'-':'+')+p(Math.floor(Math.abs(z)/60))+':'+p(Math.abs(z)%60);}
export async function main(argv:readonly string[],io:ScriptIO,env:Record<string,string>={}):Promise<CommandResult>{
 let out:string|undefined,input:string|undefined,timing:string|undefined,command:string|undefined,format='',append=false,rcWanted=false,flush=false,force=false,quiet=false,echo:'auto'|'always'|'never'='auto',limit=0,args:string[]=[];
 const opts=[{short:'I',long:'log-in',arg:'required' as const},{short:'O',long:'log-out',arg:'required' as const},{short:'B',long:'log-io',arg:'required' as const},{short:'T',long:'log-timing',arg:'required' as const},{short:'t',long:'timing',arg:'optional' as const},{short:'m',long:'logging-format',arg:'required' as const},{short:'a',long:'append'},{short:'c',long:'command',arg:'required' as const},{short:'e',long:'return'},{short:'f',long:'flush'},{short:'force',long:'force'},{short:'E',long:'echo',arg:'required' as const},{short:'o',long:'output-limit',arg:'required' as const},{short:'q',long:'quiet'}],err=(s:string,h=false)=>bad('script',s,h),seen=new Set<string>();
 try{const it=getopt(argv,opts,true);for(;;){const n=it.next();if(n.done){args=n.value;break;}const {option:o,value:v,provided}=n.value;seen.add(o);if(seen.has('T')&&seen.has('t'))return err('mutually exclusive arguments: --log-timing --timing');switch(o){
 case 'h':return ok(help);case 'V':return ok('script from util-linux 2.41.5\n');case 'I':input=v;break;case 'O':out=v;break;case 'B':out=input=v;break;case 'T':timing=v;break;case 't':timing=provided?v.replace(/^=/,''):'/dev/stderr';break;case 'm':format=v.toLowerCase();if(!['classic','advanced'].includes(format))return err("unsupported logging format: '"+v+"'");break;case 'a':append=true;break;case 'c':command=v;break;case 'e':rcWanted=true;break;case 'f':flush=true;break;case 'force':force=true;break;case 'q':quiet=true;break;case 'E':if(!['auto','always','never'].includes(v))return err("unsupported echo mode: '"+v+"'");echo=v as typeof echo;break;case 'o':{const m=/^(\d+)([KMGTPE])?(?:i?B)?$/i.exec(v);if(!m)return err("failed to parse output limit size: '"+v+"'");limit=Number(m[1])*1024**(m[2]?'KMGTPE'.indexOf(m[2].toUpperCase())+1:0);if(!Number.isSafeInteger(limit))return err('output limit out of range');break;}
 }}}catch(e){if(e instanceof UsageError)return err(e.message,e.help);throw e;}
 if(!out&&!input){out=args.shift();if(!out){out='typescript';if(!force&&await io.isLink(out))return err("output file `typescript' is a link\nUse --force if you really want to use it.\nProgram not started.");}}
 if(args.length)return err('unexpected number of arguments',true);
 if(timing){format||=input?'advanced':'classic';if(format==='classic'&&input&&out)return err("log multiple streams is mutually exclusive with 'classic' format");}
 // Probe the actual PTY before touching logs or displaying a start message.
 let session:ScriptSession,term:ScriptTerminal|null;
 try{session=await io.session();term=await io.terminal();}catch(e){return err('failed to create pseudo-terminal: '+errno(e));}
 const shell=env.SHELL||'/bin/sh',cmd=command?.replaceAll('\n',' '),start=timestamp(io.now()),begin=io.monotonic(),logs=new Map<string,ScriptLog>();
 const abort=new AbortController(),cancel=()=>abort.abort();io.signal?.addEventListener('abort',cancel,{once:true});
 if(io.signal?.aborted)cancel();
 let previous=begin,status=1,failed=false,total=0;
 const header='Script started on '+start+' ['+[...(cmd!==undefined?['COMMAND="'+cmd+'"']:[]),...(term?[...(term.type?['TERM="'+term.type+'"']:[]),...(term.name?['TTY="'+term.name+'"']:[]),'COLUMNS="'+term.columns+'" LINES="'+term.rows+'"']:['<not executed on terminal>'])].join(' ')+']\n';
 const timingWrite=async(s:string)=>{if(timing)await logs.get(timing)!.write(encoder.encode(s));};
 const info=async(k:string,v:string)=>{if(format==='advanced')await timingWrite('H 0.000000 '+k+' '+v+'\n');};
 const log=async(p:string|undefined,b:Uint8Array)=>{if(!p)return;const handle=logs.get(p)!;await handle.write(b);if(flush)await handle.flush();};
 try{
  for(const p of new Set([out,input].filter((v):v is string=>v!==undefined))){logs.set(p,await io.open(p,append));await log(p,encoder.encode(header));}
  if(timing){if(logs.has(timing))throw Error('timing log and data log must be distinct');logs.set(timing,await io.open(timing,false));}
  if(!quiet)await io.write('Script started'+(out?", output log file is '"+out+"'":'')+(input?", input log file is '"+input+"'":'')+(timing?", timing file is '"+timing+"'":'')+'.\n');
  if(timing&&format==='advanced'){await info('START_TIME',start);if(term){await info('TERM',term.type);if(term.name)await info('TTY',term.name);await info('COLUMNS',String(term.columns));await info('LINES',String(term.rows));}await info('SHELL',shell);if(cmd!==undefined)await info('COMMAND',cmd);await info('TIMING_LOG',timing);if(out)await info('OUTPUT_LOG',out);if(input)await info('INPUT_LOG',input);}
  status=await session.run([shell,command===undefined?'-i':'-c',...(command===undefined?[]:[command])],echo,async(type,data)=>{
   const now=io.monotonic(),delta=Math.max(0,now-previous).toFixed(6);previous=now;
   if(type==='S'){if(timing&&format==='advanced')await timingWrite('S '+delta+' '+String(data)+'\n');return;}
   if(typeof data==='string')throw Error('Invalid PTY byte event');
   const p=type==='I'?input:out;
   if(p){await log(p,data);total+=data.length;if(timing)await timingWrite((format==='advanced'?type+' ':'')+delta+' '+data.length+'\n');}
   if(type==='O')await io.write(data);
   if(limit&&total>=limit){failed=true;abort.abort();}
  },abort.signal);
  const done='\nScript done on '+timestamp(io.now())+' [COMMAND_EXIT_CODE="'+status+'"]\n';
  for(const p of new Set([out,input].filter((v):v is string=>v!==undefined)))await log(p,encoder.encode(done));
  if(format==='advanced'){await info('DURATION',Math.max(0,io.monotonic()-begin).toFixed(6));await info('EXIT_CODE',String(status));}
  if(!quiet)await io.write('Script done.\n');
 }catch(e){failed=true;await io.error('script: '+errno(e)+'\n');abort.abort();}
 finally{io.signal?.removeEventListener('abort',cancel);for(const f of logs.values())try{await f.close();}catch{failed=true;}}
 return {stdout:'',stderr:'',status:failed?1:rcWanted?status:0};
}
