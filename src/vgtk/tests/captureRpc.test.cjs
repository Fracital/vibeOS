const assert=require('node:assert/strict');
const {test}=require('node:test');
const {NativeRpc}=require('../../../.parity/vgtk-tests/platform/rpc.js');
const {guestCaptureClient,serveGuestCapture}=require('../../../.parity/vgtk-tests/platform/captureRpc.js');
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
function fixture(provider){
 const {port1,port2}=new MessageChannel();port1.start();port2.start();
 const a=new NativeRpc(port1),b=new NativeRpc(port2),live=new Set([42,43]);
 const page=serveGuestCapture(a,()=>provider,pid=>live.has(pid)),client=guestCaptureClient(b);
 return {page,client,live,dispose(){client.dispose();page.dispose();a.close();b.close();port1.close();port2.close();}};
}
test('capture forwards argv cwd env and raw independent stdout stderr wait status',async()=>{
 const f=fixture(async(argv,opts)=>{
  assert.deepEqual(argv,['xfce-desktop-item-edit','--print-saved-uri','file:///tmp']);
  assert.equal(opts.cwd,'/tmp');assert.deepEqual(opts.env,{LANG:'C'});
  assert.equal(opts.signal.aborted,false);
  return {stdout:Uint8Array.of(0,10,255),stderr:Uint8Array.of(13),status:1792};
 });
 try{
  const out=await f.client.scoped(42)(['xfce-desktop-item-edit','--print-saved-uri','file:///tmp'],{cwd:'/tmp',env:{LANG:'C'}});
  assert.deepEqual([...out.stdout],[0,10,255]);assert.deepEqual([...out.stderr],[13]);assert.equal(out.status,1792);
  await assert.rejects(f.client.scoped(99)(['sh']),/Invalid guest capture request/);
 }finally{f.dispose();}
});
test('capture cancellation crosses RPC, owner release and pre-abort never invent output',async()=>{
 const started=deferred();let count=0;
 const f=fixture(async(_argv,opts)=>{
  count++;started.resolve();
  await new Promise(r=>opts.signal.addEventListener('abort',r,{once:true}));
  throw new DOMException('Capture aborted','AbortError');
 });
 try{
  const abort=new AbortController(),run=f.client.scoped(42)(['sh'],{signal:abort.signal});
  await started.promise;abort.abort();await assert.rejects(run,{name:'AbortError'});
  await assert.rejects(f.client.scoped(42)(['sh'],{signal:abort.signal}),{name:'AbortError'});
  const next=f.client.scoped(43)(['sh']);
  while(count<2)await new Promise(r=>setImmediate(r));
  f.live.delete(43);f.page.release(43);await assert.rejects(next,{name:'AbortError'});
  assert.equal(count,2);
 }finally{f.dispose();}
});
