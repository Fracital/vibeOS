import type {RegisterCommand,CommandContext} from '../registry';
import {guestPath} from '../input';
import {runningNativeSession} from '../../dom/nativeSession';
import {shellExitStatus} from '../../dom/waitStatus';
import {main,type ScriptSession,type ScriptTerminal,type ScriptLog} from './script';
type Pty = {write(b:Uint8Array):Promise<number>;resize(rows:number,cols:number,w:number,h:number):Promise<void>;signal(n:number):Promise<void>;wait():Promise<number>;close():Promise<void>};
type PtyProvider={spawn(argv:readonly string[],options:{cwd:string;env:Record<string,string>;callerPid:number;signal:AbortSignal;rows:number;columns:number;pixelWidth:number;pixelHeight:number;termios?:{iflag:number;oflag:number;cflag:number;lflag:number;line:number;cc:Uint8Array;ispeed:number;ospeed:number}},handlers:{onData(b:Uint8Array):Promise<void>;onExit(n:number):void;onEnd():void;onWritable():void}):Promise<Pty>};
const bytes=(v:unknown)=>{if(!Array.isArray(v)||!v.every(n=>Number.isInteger(n)&&n>=0&&n<=255))throw Error('EIO');return Uint8Array.from(v);};
const wait=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
async function terminalSize(ctx:CommandContext){const b=bytes(await ctx.kernelCall('vibe.pty.ioctl',{fd:0,request:0x5413})),v=new DataView(b.buffer);if(b.length<8)throw Error('EIO');return {rows:v.getUint16(0,true),columns:v.getUint16(2,true),pixelWidth:v.getUint16(4,true),pixelHeight:v.getUint16(6,true)};}
async function session(ctx:CommandContext):Promise<ScriptSession>{
 const api=runningNativeSession() as unknown as {pty?:PtyProvider}|null;
 if(!api?.pty||await ctx.kernelCall('tty.isatty',{fd:0})!==true)throw Error('ENOSYS');
 // Requires held caller-owned PTY. Do not create a second Dusk line discipline.
 const provider=api.pty;
 return {async run(argv,echo,event,signal){
  const size=await terminalSize(ctx),b=bytes(await ctx.kernelCall('vibe.pty.ioctl',{fd:0,request:0x5401})),v=new DataView(b.buffer);
  if(b.length!==60)throw Error('EIO');
  const termios={iflag:v.getUint32(0,true),oflag:v.getUint32(4,true),cflag:v.getUint32(8,true),lflag:v.getUint32(12,true),line:b[16],cc:b.slice(17,49),ispeed:v.getUint32(52,true),ospeed:v.getUint32(56,true)};
  if(echo==='never')termios.lflag&=~0o10;else if(echo==='always')termios.lflag|=0o10;
  let child:Pty|undefined,ended=false,stopped=false,generation=0,wake:(()=>void)|undefined,resolveEnd!:()=>void;
  let pending=Promise.resolve(),failure:unknown;
  const end=new Promise<void>(r=>resolveEnd=r),ready=()=>{generation++;wake?.();wake=undefined;};
  const onEnd=()=>{ended=true;ready();resolveEnd();};
  const cancel=()=>{stopped=true;ready();void child?.close().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  await ctx.kernelCall('tty.setRawMode',{raw:true});
  const release=ctx.onSignal(sig=>{
   if(sig==='SIGWINCH')void terminalSize(ctx).then(async s=>{if(child&&!ended){await event('S','SIGWINCH '+s.columns+' '+s.rows);await child.resize(s.rows,s.columns,s.pixelWidth,s.pixelHeight);}}).catch(e=>{failure=e;cancel();});
   else{const n=({SIGINT:2,SIGTERM:15,SIGHUP:1,SIGQUIT:3} as Record<string,number>)[sig];if(n)void child?.signal(n).catch(()=>{});}
  });
  try{
   child=await provider.spawn(argv,{cwd:ctx.cwd,env:ctx.env,callerPid:ctx.pid,signal,...size,termios},{onData(data){pending=pending.then(()=>event('O',data.slice())).catch(e=>{failure=e;cancel();});return pending;},onExit:()=>{stopped=true;ready();},onEnd,onWritable:ready});
   if(signal.aborted)cancel();
   const input=(async()=>{
    while(!ended&&!stopped&&!signal.aborted){
     const r=await ctx.kernelCall('vibe.pty.read',{wait:false,max:8192});if(r===null)break;const b=bytes(r);if(!b.length){await wait(10);continue;}
     await event('I',b);let pos=0;
     while(pos<b.length&&!stopped&&!ended){const g=generation,n=await child!.write(b.subarray(pos));if(!Number.isInteger(n)||n<0||n>b.length-pos)throw Error('EIO');pos+=n;if(pos<b.length&&g===generation)await new Promise<void>(r=>wake=r);}
    }
   })().catch(e=>{if(!stopped&&!ended){failure=e;cancel();}});
   const status=await child.wait();stopped=true;ready();await end;await pending;await input;if(failure)throw failure;return shellExitStatus(status);
  }finally{release();signal.removeEventListener('abort',cancel);await child?.close();await ctx.kernelCall('tty.setRawMode',{raw:false}).catch(()=>{});}
 }};
}
export function registerCommands(register:RegisterCommand):void{
 register('script',{async run(ctx){
  const r=await main(ctx.argv,{
   now:()=>new Date(),monotonic:()=>performance.now()/1000,signal:ctx.signal,write:ctx.write,error:ctx.error,
   terminal:async()=>{const size=await terminalSize(ctx);return {type:ctx.env.TERM??'',name:null,rows:size.rows,columns:size.columns};},
   isLink:async p=>{try{const s=await ctx.vfs.lstat(guestPath(ctx,p),ctx.caller);return s.isSymlink||s.nlink>1;}catch(e){if((e as {code?:string}).code==='ENOENT')return false;throw e;}},
   open:async(p,append):Promise<ScriptLog>=>{
    if(p==='/dev/stderr')return {write:ctx.error,flush:async()=>{},close:async()=>{}};
    const {handle,size}=await ctx.fs.openHandle(guestPath(ctx,p),1|64|(append?1024:512),ctx.caller);let pos=append?size:0;
    return {async write(b){while(b.length){const n=(await ctx.fs.writeHandle(handle,b,pos,ctx.caller)).bytesWritten;if(!n||n>b.length)throw Error('EIO');pos+=n;b=b.subarray(n);}},flush:()=>ctx.fs.fsyncHandle(handle,ctx.caller),close:()=>ctx.fs.closeHandle(handle,ctx.caller)};
   },session:()=>session(ctx),
  },ctx.env);await ctx.write(r.stdout);await ctx.error(r.stderr);return r.status;
 }},{upstream:'util-linux 2.41.5 term-utils/script.c',signals:['SIGWINCH','SIGINT','SIGTERM','SIGHUP','SIGQUIT']});
}
