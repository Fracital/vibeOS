// Relay capture to the existing kernel pipe/EOF provider. AbortSignal is
// not structured-cloneable; a private transferred port carries cancellation.
import type {NativeRpc} from './rpc';
import type {SpawnCaptureOptions,SpawnCaptureResult} from './types';
type Capture=(argv:string[],options?:SpawnCaptureOptions)=>Promise<SpawnCaptureResult>;
type WireOptions=Omit<SpawnCaptureOptions,'signal'>;
const aborted=()=>new DOMException('Capture aborted','AbortError');
export function serveGuestCapture(rpc:NativeRpc,provider:()=>Capture|undefined,live:(pid:number)=>boolean){
 const active=new Map<MessagePort,{pid:number;abort:AbortController}>();
 let dead=false;
 rpc.handle('guest.spawnCapture',async(pid:number,argv:string[],options:WireOptions,port:MessagePort)=>{
  const capture=provider();
  try{
   if(dead||!capture||!Number.isSafeInteger(pid)||pid<0||(pid!==0&&!live(pid))||
    !Array.isArray(argv)||!argv.length||argv.some(a=>typeof a!=='string')||
    !options||typeof options!=='object'||options.cwd!==undefined&&typeof options.cwd!=='string'||
    options.env!==undefined&&(!options.env||typeof options.env!=='object'||Array.isArray(options.env)||Object.values(options.env).some(v=>typeof v!=='string')))throw Error('Invalid guest capture request');
   const abort=new AbortController();
   active.set(port,{pid,abort});
   port.onmessage=event=>{if(event.data==='abort')abort.abort();};
   port.onmessageerror=()=>abort.abort();
   let result:SpawnCaptureResult;
   try{result=await capture(argv,{cwd:options.cwd,env:options.env,signal:abort.signal});}
   catch(error){if(abort.signal.aborted)throw aborted();throw error;}
   if(abort.signal.aborted||dead||(pid!==0&&!live(pid)))throw aborted();
   return result;
  }finally{active.delete(port);port.close();}
 });
 return {
  release(pid:number){for(const e of active.values())if(e.pid===pid)e.abort.abort();},
  dispose(){dead=true;for(const e of active.values())e.abort.abort();},
 };
}
export function guestCaptureClient(rpc:NativeRpc){
 const active=new Map<MessagePort,number>();
 let dead=false;
 const cancel=(port:MessagePort)=>{if(active.has(port))port.postMessage('abort');};
 const scoped=(pid:number):Capture=>async(argv,options={})=>{
  if(dead||options.signal?.aborted)throw aborted();
  const {signal,...wire}=options;
  const {port1,port2}=new MessageChannel();
  active.set(port1,pid);
  const abort=()=>cancel(port1);
  signal?.addEventListener('abort',abort,{once:true});
  try{
   return await rpc.call<SpawnCaptureResult>('guest.spawnCapture',[pid,argv,wire,port2],[port2],null);
  }finally{
   active.delete(port1);signal?.removeEventListener('abort',abort);port1.close();port2.close();
  }
 };
 return {scoped,release(pid:number){for(const [port,owner] of active)if(owner===pid)cancel(port);},dispose(){dead=true;for(const port of active.keys())cancel(port);}};
}
