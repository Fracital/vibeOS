// GNU coreutils 9.7 src/tsort.c (GPL-3.0-or-later).
// Copyright (C) 1998-2025 Free Software Foundation, Inc. Mark Kettenis.
import {ancillary,quote,reasons,version,type CommandResult} from './common';
export interface TsortIO {
 read(size:number):Promise<Uint8Array>;
 open(path:string):Promise<{read(size:number):Promise<Uint8Array>;close():Promise<void>}>;
}
interface Item {str:string;count:number;printed:boolean;qlink?:Item;top:Item[]}
const encode=new TextEncoder();
function compare(a:string,b:string):number {
 const aa=encode.encode(a),bb=encode.encode(b);
 for(let i=0;i<Math.min(aa.length,bb.length);i++)if(aa[i]!==bb[i])return aa[i]-bb[i];
 return aa.length-bb.length;
}
const usage=()=> 'Usage: tsort [OPTION] [FILE]\nWrite totally ordered list consistent with the partial ordering in FILE.\n\nWith no FILE, or when FILE is -, read standard input.\n\n'+ancillary('tsort');
const reason=(e:unknown)=>reasons[(e as {code?:string})?.code??'EIO']??String((e as Error).message??e);
async function* tokens(read:(n:number)=>Promise<Uint8Array>):AsyncGenerator<string>{
 const decoder=new TextDecoder('utf-8',{ignoreBOM:true});let pending='';
 for(;;){
  const chunk=await read(32768);if(!chunk.length)break;
  pending+=decoder.decode(chunk,{stream:true});
  const parts=pending.split(/[ \t\n]+/);pending=parts.pop()!;
  for(const part of parts)if(part)yield part.split('\0')[0];
 }
 pending+=decoder.decode();if(pending)yield pending.split('\0')[0];
}
export async function main(argv:readonly string[],io:TsortIO):Promise<CommandResult>{
 let stdout='',stderr='',status=0;
 const result=()=>({stdout,stderr,status});
 const diag=(s:string)=>{stderr+='tsort: '+s+'\n';status=1;};
 const fail=(s:string,help=false)=>{diag(s);if(help)stderr+="Try 'tsort --help' for more information.\n";return result();};
 let idx=0;
 for(;idx<argv.length;idx++){
  const arg=argv[idx];if(arg==='--'){idx++;break;}if(arg==='-'||!arg.startsWith('-'))break;
  if(arg==='--help'||arg==='--h'||arg==='--he'||arg==='--hel'){stdout=usage();return result();}
  if(arg.startsWith('--v')&&'--version'.startsWith(arg)){stdout=version('tsort','Mark Kettenis');return result();}
  return fail(arg.startsWith('--')?"unrecognized option '"+arg+"'":"invalid option -- '"+arg[1]+"'",true);
 }
 if(argv.length-idx>1)return fail('extra operand '+(quote(argv[idx+1])===argv[idx+1]?"'"+argv[idx+1]+"'":quote(argv[idx+1])),true);
 const file=argv[idx]??'-';let input:{read(size:number):Promise<Uint8Array>;close():Promise<void>}|undefined;
 try{if(file!=='-')input=await io.open(file);}catch(e){return fail(quote(file)+': '+reason(e));}
 const nodes=new Map<string,Item>();
 const search_item=(s:string)=>{let k=nodes.get(s);if(!k){k={str:s,count:0,printed:false,top:[]};nodes.set(s,k);}return k;};
 let j:Item|undefined;
 try{
  for await(const token of tokens(n=>input?input.read(n):io.read(n))){
   const k=search_item(token);
   if(j){if(j!==k){k.count++;j.top.unshift(k);}j=undefined;}
   else j=k;
  }
 }catch(e){return fail(quote(file)+': read error: '+reason(e));}
 finally{if(input)await input.close();}
 if(j)return fail(quote(file)+': input contains an odd number of tokens');
 // The C AVL walk is in-order; a sorted array preserves that exact order.
 const ordered=[...nodes.values()].sort((a,b)=>compare(a.str,b.str));let remaining=ordered.length;
 while(remaining>0){
  const queue=ordered.filter(k=>!k.printed&&k.count===0);
  for(let i=0;i<queue.length;i++){
   const k=queue[i];stdout+=k.str+'\n';k.printed=true;remaining--;
   for(const suc of k.top)if(--suc.count===0)queue.push(suc);
  }
  if(!remaining)break;
  diag(quote(file)+': input contains a loop:');
  let loop:Item|undefined;
  // detect_loop walks predecessors in lexical order, links the path and
  // removes the first encountered back edge, just as the upstream walker.
  do{
   for(const k of ordered){
    if(k.count<=0)continue;
    if(!loop){loop=k;continue;}
    const p=k.top.indexOf(loop);if(p<0)continue;
    if(k.qlink){
     while(loop){
      const tmp:Item|undefined=loop.qlink;diag(loop.str);
      if(loop===k){k.top[p].count--;k.top.splice(p,1);break;}
      loop.qlink=undefined;loop=tmp;
     }
     while(loop){const tmp:Item|undefined=loop.qlink;loop.qlink=undefined;loop=tmp;}
     break;
    }
    k.qlink=loop;loop=k;
   }
  }while(loop);
 }
 return result();
}
