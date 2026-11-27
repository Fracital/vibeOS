// GNU coreutils 9.7 src/shred.c. Copyright (C) 1999-2025 FSF.
// GPL-3.0-or-later. Overwrite logical bytes, not guaranteed physical erasure.
import {commandUsage} from '../command-usage';
import {parseOptions,forcedQuote,errorReason,success,failure} from './standard-options';
import type {CommandResult} from './common';
export interface ShredFile{size:number;block:number;write(bytes:Uint8Array,offset:number):Promise<number>;sync():Promise<void>;truncate(size:number):Promise<void>;close():Promise<void>;remove?(how:string):Promise<void>}
export interface ShredIO{open(path:string,force:boolean):Promise<ShredFile>;random(size:number,source?:string):Promise<Uint8Array>;signal?:AbortSignal;progress?(s:string):Promise<void>}
const q=forcedQuote;
const groups:(number|number[])[]=[2,[0,4095],[0x555,0xaaa],1,[0x249,0x492,0x6db,0x924,0xb6d,0xdb6],Array.from({length:14},(_,i)=>(i+1)*0x111).filter(x=>x!==0x555&&x!==0xaaa),1,[0x1000,0x1249,0x1492,0x16db,0x1924,0x1b6d,0x1db6,0x1fff],Array.from({length:14},(_,i)=>0x1000+(i+1)*0x111),1];
export async function patterns(n:number,choose:(max:number)=>Promise<number>):Promise<number[]>{
 let random=0,remain=n;const fixed:number[]=[];
 for(let i=0;remain;i=(i+1)%groups.length){const g=groups[i];if(typeof g==='number'){const k=Math.min(g,remain);random+=k;remain-=k;}else if(g.length<=remain){fixed.push(...g);remain-=g.length;}else if(remain<2||3*remain<g.length){random+=remain;remain=0;}else{for(let j=0;remain;j++)if(await choose(g.length-j)<remain){fixed.push(g[j]);remain--;}}}
 const out:number[]=[];let accumulator=random-1;
 for(let i=0;i<n;i++){if(accumulator<=random-1){out.push(-1);accumulator+=n-1;}else{const j=await choose(fixed.length);out.push(fixed.splice(j,1)[0]);}accumulator-=random-1;}
 return out;
}
export function fillPattern(type:number,size:number,offset=0):Uint8Array{const b=new Uint8Array(size);const bits=(type&4095)*4097;const p=[bits>>>4&255,bits>>>8&255,bits&255];for(let i=0;i<size;i++)b[i]=p[(i+offset)%3]^((type&4096)&&((i+offset)%512===0)?128:0);return b;}
const sizeVal=(s:string)=>{const m=/^(\d+)([KMGTPE](?:i?B)?|b)?$/.exec(s);if(!m)return NaN;return Number(m[1])*(m[2]==='b'?512:m[2]? (m[2].endsWith('B')&&!m[2].endsWith('iB')?1000:1024)**('KMGTPE'.indexOf(m[2][0])+1):1);};
export async function main(args:string[],io:ShredIO,env:Record<string,string>={}):Promise<CommandResult>{
 if(args.length===1&&args[0]==='--version')return success(commandUsage.shred.version);
 let iterations=3,size:number|undefined,zero=false,exact=false,force=false,remove:string|undefined,source:string|undefined,verbose=false,err:string|undefined;
 const a=parseOptions('shred',args,()=>commandUsage.shred.help,'',[
 {long:'iterations',short:'n',arg:'required',apply:v=>{iterations=Number(v);if(!/^\d+$/.test(v!)||!Number.isSafeInteger(iterations))err='invalid number of passes: '+q(v!);}},
 {long:'size',short:'s',arg:'required',apply:v=>{size=sizeVal(v!);if(!Number.isSafeInteger(size))err='invalid file size: '+q(v!);}},
 {long:'zero',short:'z',apply:()=>zero=true},{long:'exact',short:'x',apply:()=>exact=true},{long:'force',short:'f',apply:()=>force=true},
 {long:'remove',arg:'optional',apply:v=>{remove=v??'wipesync';if(!['unlink','wipe','wipesync'].includes(remove))err="invalid argument "+q(remove)+" for '--remove'\nValid arguments are:\n  - 'unlink'\n  - 'wipe'\n  - 'wipesync'\nTry 'shred --help' for more information.";}},{long:'remove-default',short:'u',hidden:true,apply:()=>remove='wipesync'},
 {long:'random-source',arg:'required',apply:v=>source=v},{long:'verbose',short:'v',apply:()=>verbose=true}
 ],env);if(!Array.isArray(a))return a;if(err)return failure('shred',err);if(!a.length)return failure('shred','missing file operand',true);
 if(iterations>1000000)return failure('shred','too many passes');
 const choose=async(n:number)=>{if(n<=1)return 0;const lim=Math.floor(4294967296/n)*n;for(;;){const bytes=await io.random(4,source);if(bytes.length!==4)throw Error('random source exhausted');const v=new DataView(bytes.buffer,bytes.byteOffset,4).getUint32(0);if(v<lim)return v%n;}};
 let stderr='';for(const path of a){let f:ShredFile|undefined;try{f=await io.open(path,force);if(remove&&!f.remove)throw Error('atomic inode removal provider unavailable');const len=size??(exact?f.size:Math.ceil(f.size/f.block)*f.block);if(!Number.isSafeInteger(len)||len<0)throw Error('invalid size');const passes=await patterns(iterations,choose);if(zero)passes.push(0);
 for(let i=0;i<passes.length;i++){const p=passes[i];if(verbose)await io.progress?.('shred: '+q(path)+': pass '+(i+1)+'/'+passes.length+' ('+(p<0?'random':Array.from(fillPattern(p,3),x=>x.toString(16).padStart(2,'0')).join(''))+')...\n');
 for(let pos=0;pos<len;){if(io.signal?.aborted)throw Error('interrupted');const n=Math.min(65536,len-pos),bytes=p<0?await io.random(n,source):fillPattern(p,n,pos);if(bytes.length!==n)throw Error('random source exhausted');let off=0;while(off<n){const wrote=await f.write(bytes.subarray(off),pos+off);if(!Number.isInteger(wrote)||wrote<=0||wrote>n-off)throw Error('short write');off+=wrote;}pos+=n;}await f.sync();}
 if(remove){await f.truncate(0);await f.sync();await f.remove!(remove);}
 }catch(e){stderr+='shred: '+q(path)+': '+errorReason(e)+'\n';}finally{if(f)try{await f.close();}catch(e){stderr+='shred: '+q(path)+': '+errorReason(e)+'\n';}}}
 return {stdout:'',stderr,status:stderr?1:0};
}
