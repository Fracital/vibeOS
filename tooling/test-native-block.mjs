import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../src/dom/nativeBlock.ts',import.meta.url),'utf8');
const transpile=text=>ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const url=text=>'data:text/javascript;base64,'+Buffer.from(transpile(text)).toString('base64');
const stub=url('export const fsError=(code,syscall,path)=>Object.assign(Error(code+":"+path),{code})');
const {installSessionBlockRegistry,bindBlockLease,openBlock,blockIoctl,blockRangeIoctl,blockSnapshot,blockRdev}=await import(url(source.replace("'./guestFs'",JSON.stringify(stub))));
test('exclusive maintenance lease is confined to the child and exact block device',async()=>{
 const info={path:'/dev/loop0',name:'loop0',major:7,minor:0,size:4096,sectorSize:512,readOnly:false,backingName:'image',offset:0};
 const bytes=new Uint8Array(info.size);
 const device={info,read:async(o,n)=>bytes.slice(o,o+n),write:async(o,b)=>bytes.set(b,o),flush:async()=>{}};
 let acquired=0, released=0, exclusive=true;
 const registry={list:()=>[info],acquire:()=>{acquired++;if(exclusive)throw Object.assign(Error('EBUSY'),{code:'EBUSY'});return {device,release:()=>released++}},procPartitions:()=> 'loop0',procMounts:()=>'',sysBlock:()=>({'/sys/block':null}),subscribe:()=>()=>{}};
 installSessionBlockRegistry(registry);
 const unbind=bindBlockLease(123,device);
 const a=openBlock(info.path,2,123);
 await a.device.write(512,Uint8Array.of(1,2,3));
 assert.deepEqual(await a.device.read(512,3),Uint8Array.of(1,2,3));
 assert.throws(()=>openBlock(info.path,2,124),{code:'EBUSY'});
 assert.equal(acquired,1);
 assert.equal(new DataView(blockIoctl(device,0x80081272).buffer).getBigUint64(0,true),4096n);
 assert.equal(new DataView(blockIoctl(device,0x1268).buffer).getInt32(0,true),512);
 assert.equal(blockRdev(info),0x700);
 assert.equal(blockSnapshot().partitions,'loop0');
 unbind();assert.throws(()=>openBlock(info.path,2,123),{code:'EBUSY'});
 await a.release();await a.release();assert.equal(released,0);
 exclusive=false;const b=openBlock(info.path,0,123);await b.release();assert.equal(released,1);
});

test('range ioctls modify only aligned blocks and reject readonly, short and out-of-range requests',async()=>{
 const bytes=new Uint8Array(4096).fill(0xaa);
 const info={path:'/dev/loop0',name:'loop0',major:7,minor:0,size:4096,sectorSize:512,readOnly:false,backingName:'image',offset:0};
 let flushed=0,discarded=0;
 const device={info,read:async(o,n)=>bytes.slice(o,o+n),write:async(o,b)=>bytes.set(b,o),flush:async()=>{flushed++}};
 const range=(off,len)=>{const b=new Uint8Array(16),v=new DataView(b.buffer);v.setBigUint64(0,BigInt(off),true);v.setBigUint64(8,BigInt(len),true);return b;};
 await blockRangeIoctl(device,0x127f,2,range(512,1024));
 assert.ok(bytes.subarray(512,1536).every(b=>b===0));
 assert.ok(bytes.subarray(0,512).every(b=>b===0xaa));
 assert.ok(bytes.subarray(1536).every(b=>b===0xaa));
 await blockRangeIoctl(device,0x1277,2,range(1536,512));
 assert.ok(bytes.subarray(1536,2048).every(b=>b===0));
 device.discard=async(o,n)=>{discarded++;bytes.fill(0,o,o+n);};
 await blockRangeIoctl(device,0x1277,2,range(2048,512));
 assert.equal(discarded,1);assert.equal(flushed,3);
 await assert.rejects(blockRangeIoctl(device,0x127f,0,range(0,512)),{code:'EBADF'});
 await assert.rejects(blockRangeIoctl(device,0x127f,2,range(1,512)),{code:'EINVAL'});
 await assert.rejects(blockRangeIoctl(device,0x1277,2,range(4096,512)),{code:'EINVAL'});
 await assert.rejects(blockRangeIoctl(device,0x1277,2,new Uint8Array(8)),{code:'EINVAL'});
 assert.equal(flushed,3);
});

test('system bus uses exactly the installed registry and retained backing until detach',async()=>{
 const {installSessionBlockRegistry,sessionSystemBusContext}=await import(url(source.replace("'./guestFs'",JSON.stringify(stub))+'\n// system bus isolated module'));
 assert.equal(sessionSystemBusContext(),undefined);
 let attached,closed=0,drained=0,scanned=[];
 const info={path:'/dev/loop0',name:'loop0',major:7,minor:0,size:4096,sectorSize:512,readOnly:false,backingName:'retained',offset:0};
 const registry={list:()=>attached?[info]:[],acquire:()=>assert.fail('unexpected acquire'),procPartitions:()=>'',procMounts:()=>'',sysBlock:()=>({}),subscribe:()=>()=>{},
  attachLoop(backing,options){attached={backing,options};return info;},
  async detachLoop(path){assert.equal(path,info.path);await attached.backing.close();await attached.backing.close();attached=undefined;}
 };
 const data=new Uint8Array(8192).fill(7);
 const lease={backing:{name:'retained',size:data.length,readOnly:false,read:async(o,n)=>data.slice(o,o+n),write:async(o,b)=>data.set(b,o),flush:async()=>{}},release(){closed++;}};
 const inspect=async()=>({filesystem:undefined});
 installSessionBlockRegistry(registry,{inspect});
 const initial=sessionSystemBusContext(async()=>{drained++;});
 assert.equal(initial.registry,registry);assert.equal(initial.providers.inspect,inspect);
 await assert.rejects(initial.providers.loopSetup({fdLease:lease,options:[]}),{code:'ENOSYS'});
 assert.equal(attached,undefined);assert.equal(closed,0);
 installSessionBlockRegistry(registry,{rescan:async path=>scanned.push(path)});
 const context=sessionSystemBusContext(async()=>{drained++;});
 assert.equal(context.registry,registry);assert.equal(context.providers.inspect,inspect);
 await assert.rejects(context.providers.loopSetup({fdLease:lease,options:[['offset',{signature:'t',value:2n**60n}]]}),{code:'EINVAL'});
 await assert.rejects(context.providers.loopSetup({fdLease:lease,options:[['invented',{signature:'b',value:true}]]}),{code:'EOPNOTSUPP'});
 assert.equal(await context.providers.loopSetup({fdLease:lease,options:[['offset',{signature:'t',value:512n}],['size',{signature:'t',value:4096n}],['read-only',{signature:'b',value:true}]]}),info);
 assert.deepEqual(attached.options,{offset:512,size:4096,readOnly:true,partscan:true});
 assert.deepEqual(scanned,[info.path]);
 assert.deepEqual(await attached.backing.read(0,4),Uint8Array.of(7,7,7,7));
 assert.equal(closed,0);
 await registry.detachLoop(info.path);
 assert.equal(closed,1);assert.equal(drained,1);
 assert.throws(()=>installSessionBlockRegistry({...registry}),/already installed/);
});
