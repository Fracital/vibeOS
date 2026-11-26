const assert=require('node:assert/strict');
const {test}=require('node:test');
const {NativeRpc}=require('../../../.parity/vgtk-tests/platform/rpc.js');
const {guestPtyClient,serveGuestPtys}=require('../../../.parity/vgtk-tests/platform/ptyRpc.js');
const options={rows:24,columns:80,pixelWidth:640,pixelHeight:480};
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
function fixture(spawn){
 const {port1,port2}=new MessageChannel();port1.start();port2.start();
 const a=new NativeRpc(port1),b=new NativeRpc(port2),live=new Set([42,43]);
 const page=serveGuestPtys(a,()=>({spawn}),pid=>live.has(pid)),client=guestPtyClient(b);
 return {page,client,live,async dispose(){await client.dispose();await page.dispose();a.close();b.close();port1.close();port2.close();}};
}
const handlers={onData(){},onExit(){},onEnd(){},onWritable(){}};
test('PTY passes executable, cwd, environment, actual parent, partial writes, errno and separate exit/EOF',async()=>{
 let receive,closed=0;const events=[];
 const f=fixture(async(argv,opts,h)=>{
  assert.deepEqual(argv,['custom','-i']);assert.deepEqual(opts,{...options,callerPid:42,executable:'/bin/dsh',cwd:'/tmp',env:{TERM:'xterm'}});
  receive=h;await h.onData(Uint8Array.of(1,2));
  return {pid:99,async write(b){if(b[0]===0)throw Object.assign(Error('again'),{errno:6});return b.length-1;},
   async resize(...dims){events.push(['size',dims]);},async setReadEnabled(v){events.push(['read',v]);},async getEraseChar(){return 127;},async close(){closed++;}};
 });
 try{
  const pause=deferred();let entered=deferred(),output=[];
  const job=await f.client.scoped(42).spawn(['custom','-i'],{...options,executable:'/bin/dsh',cwd:'/tmp',env:{TERM:'xterm'}},{...handlers,onData:async b=>{output.push([...b]);if(b[0]===3){entered.resolve();await pause.promise;}},onExit:s=>events.push(['exit',s]),onEnd:()=>events.push(['end']),onWritable:()=>events.push(['write-ready'])});
  assert.equal(job.pid,99);assert.deepEqual(output,[[1,2]]);
  let acknowledged=false;const pending=receive.onData(Uint8Array.of(3)).then(()=>acknowledged=true);
  await entered.promise;assert.equal(acknowledged,false);pause.resolve();await pending;assert.equal(acknowledged,true);
  assert.equal(await job.write(Uint8Array.of(7,8)),1);await assert.rejects(job.write(Uint8Array.of(0)),{errno:6});
  await job.resize(30,90,700,500);await job.setReadEnabled(false);assert.equal(await job.getEraseChar(),127);
  receive.onWritable();receive.onExit(7<<8);receive.onEnd();await job.setReadEnabled(true);
  assert.deepEqual(events,[['size',[30,90,700,500]],['read',false],['write-ready'],['exit',1792],['end'],['read',true]]);
  await job.close();await job.close();assert.equal(closed,1);
  await assert.rejects(job.write(Uint8Array.of(1)),/closed/);
 }finally{await f.dispose();}
});
test('PTY owner is validated and late spawn closes when the actual owner exits',async()=>{
 let closed=0;const entered=deferred(),resume=deferred();
 const f=fixture(async(_argv,opts)=>{assert.equal(opts.callerPid,42);entered.resolve();await resume.promise;return {pid:99,async close(){closed++;}};});
 try{
  await assert.rejects(f.client.scoped(42).spawn(['sh'],{...options,callerPid:43},handlers),/owner/);
  await assert.rejects(f.client.scoped(77).spawn(['sh'],options,handlers),/Invalid/);
  const opening=f.client.scoped(42).spawn(['sh'],options,handlers);
  await entered.promise;f.live.delete(42);await f.page.release(42);resume.resolve();
  await assert.rejects(opening,/owner ended/);assert.equal(closed,1);
 }finally{await f.dispose();}
});
