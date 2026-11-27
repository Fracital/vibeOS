// util-linux 2.41.5 term-utils/scriptreplay.c
import type {CommandResult} from "../coreutils/common";
import {getopt,int32,bad,ok,errno,UsageError} from "./getopt";
const help="\nUsage:\n scriptreplay [options] <timingfile> [<typescript> [<divisor>]]\n\nPlay back terminal typescripts, using timing information.\n\nOptions:\n -t, --timing <file>     script timing log file\n -T, --log-timing <file> alias to -t\n -I, --log-in <file>     script stdin log file\n -O, --log-out <file>    script stdout log file (default)\n -B, --log-io <file>     script stdin and stdout log file\n\n -s, --typescript <file> deprecated alias to -O\n\n     --summary           display overview about recorded session and exit\n -d, --divisor <num>     speed up or slow down execution with time divisor\n -m, --maxdelay <num>    wait at most this many seconds between updates\n -x, --stream <name>     stream type (out, in, signal or info)\n -c, --cr-mode <type>    CR char mode (auto, never, always)\n\n -h, --help              display this help\n -V, --version           display version\n\nKey bindings:\n space        toggles between pause and play\n up-arrow     increases playback speed with ten percent\n down-arrow   decreases playback speed with ten percent\n\nFor more details see scriptreplay(1).\n";
export interface ReplayIO{
 readFile(path:string):Promise<Uint8Array>;
 write(data:Uint8Array|string):Promise<void>;
 sleep(seconds:number):Promise<void>;
}
const decode=new TextDecoder();
export async function main(argv:readonly string[],io:ReplayIO):Promise<CommandResult>{
 let timing:string|undefined,out:string|undefined,input:string|undefined,both:string|undefined,divisor=1,diviOpt=false,maxDelay=0,cr='auto',summary=false,streams='',args:string[]=[];
 const opts=[{short:'t',long:'timing',arg:'required' as const},{short:'T',long:'log-timing',arg:'required' as const},{short:'I',long:'log-in',arg:'required' as const},{short:'O',long:'log-out',arg:'required' as const},{short:'B',long:'log-io',arg:'required' as const},{short:'s',long:'typescript',arg:'required' as const},{short:'summary',long:'summary'},{short:'d',long:'divisor',arg:'required' as const},{short:'m',long:'maxdelay',arg:'required' as const},{short:'x',long:'stream',arg:'required' as const},{short:'c',long:'cr-mode',arg:'required' as const}],err=(s:string,h=false)=>bad('scriptreplay',s,h);
 const numeric=(s:string)=>{if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s)||!Number.isFinite(Number(s)))throw new UsageError("failed to parse number: '"+s+"'");return Number(s);};
 const seen=new Set<string>();
 try{const it=getopt(argv,opts,true);for(;;){const n=it.next();if(n.done){args=n.value;break;}const {option:o,value:v}=n.value;seen.add(o);if(seen.has('O')&&seen.has('s'))return err('mutually exclusive arguments: --log-out --typescript');switch(o){
 case 'h':return ok(help);case 'V':return ok('scriptreplay from util-linux 2.41.5\n');case 't':case 'T':timing=v;break;case 'I':input=v;break;case 'O':case 's':out=v;break;case 'B':both=v;break;case 'summary':summary=true;break;case 'd':divisor=numeric(v);diviOpt=true;break;case 'm':maxDelay=numeric(v);break;case 'x':{const i=['in','out','signal','info'].indexOf(v);if(i<0)return err("unsupported stream name: '"+v+"'");const s='IOSH'[i];if(!streams.includes(s))streams+=s;break;}case 'c':if(!['auto','never','always'].includes(v))return err("unsupported mode name: '"+v+"'");cr=v;break;
 }}}catch(e){if(e instanceof UsageError)return err(e.message,e.help);throw e;}
 if(summary)streams='H';
 timing??=args.shift();if(!out&&!input&&!both&&!summary)out=args.shift()??'typescript';
 if(!diviOpt&&args.length)try{divisor=numeric(args[0]);}catch(e){return err((e as Error).message);}
 if(!timing)return err('timing file not specified');
 let text:string;try{text=decode.decode(await io.readFile(timing));}catch(e){return err('cannot open '+timing+': '+errno(e));}
 const files=new Map<string,{bytes:Uint8Array;position:number}>(),assoc=new Map<string,string>();
 for(const [types,path] of [['O',out],['I',input],['IO',both]] as const)if(path){try{const bytes=await io.readFile(path);files.set(path,{bytes,position:bytes.indexOf(10)+1});for(const t of types)assoc.set(t,path);}catch(e){return err('cannot open '+path+': '+errno(e));}}
 if(!streams)streams=out||both?'O':input?'I':'';
 const def=streams==='I'?'I':'O',multi=/^[A-Za-z]/.test(text);
 let elapsed=0;for(const [i,line] of text.split('\n').entries()){
  if(!line)continue;
  const m=multi?/^([IOSH])\s+(\d+(?:\.\d+)?)\s+(.+)$/.exec(line):/^(\d+(?:\.\d+)?)\s+(\d+)$/.exec(line);
  if(!m)return err(timing+': line '+(i+1)+': timing file error: Invalid argument');
  const type=multi?m[1]:def,time=Number(m[multi?2:1]),value=m[multi?3:2];
  elapsed+=time;const path=assoc.get(type),log=path?files.get(path):undefined;
  let bytes:Uint8Array|undefined;
  if(type==='I'||type==='O'){
   const count=Number(value);if(!/^\d+$/.test(value)||!Number.isSafeInteger(count)||count<0)return err(timing+': line '+(i+1)+': timing file error: Invalid argument');
   if(log){bytes=log.bytes.slice(log.position,log.position+count);log.position+=count;}
  }
  if(!streams.includes(type)||(!log&&type!=='H'&&type!=='S'))continue;
  let delay=divisor?Math.trunc(elapsed)/divisor+(elapsed-Math.trunc(elapsed))/divisor:elapsed;if(maxDelay>0)delay=Math.min(delay,maxDelay);
  if(!summary&&delay>=.0001)await io.sleep(delay);elapsed=0;
  if(type==='H'||type==='S'){const space=value.indexOf(' '),name=space<0?value:value.slice(0,space),rest=space<0?'':value.slice(space+1);await io.write(type==='H'?name.padStart(10)+':  '+rest+'\n':name+'  '+rest+'\n');}
  else if(bytes){if(cr==='always'||cr==='auto'&&type==='I')bytes=bytes.map(b=>b===13?10:b);await io.write(bytes);}
 }
 await io.write('\n');return ok();
}
