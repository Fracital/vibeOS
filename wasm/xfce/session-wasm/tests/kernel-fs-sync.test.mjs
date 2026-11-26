import assert from 'node:assert/strict';
import {test} from 'node:test';
import {KernelFs,OP} from '../www/kernel-fs.mjs';

const payload = args => {
	const bytes = new TextEncoder().encode(JSON.stringify(args));
	const out = new Uint8Array(4 + bytes.length);
	new DataView(out.buffer).setUint32(0,bytes.length,true);
	out.set(bytes,4);
	return out;
};
const open = (fs,path,pid=3,flags=2)=>fs.request(pid,OP.OPEN,0,flags,payload({ino:fs.page('stat',path).ino})).value;
const call = (fs,op,h,args={},pid=3)=>fs.request(pid,op,h,0,payload(args));

test('standalone C ABI sync validates process handle and awaits persistent commit',async()=>{
	const fs = new KernelFs(); await fs.start();
	assert.equal(OP.FSYNC,21); assert.equal(OP.FALLOCATE,22);
	fs.page('write','/home/xfce/a','seed'); fs.page('write','/tmp/a','seed');
	const h = open(fs,'/home/xfce/a'), t = open(fs,'/tmp/a');
	assert.equal(call(fs,21,h,{},4).value,-8);
	assert.equal(call(fs,21,h).value,0);
	let done;
	fs.persistent=true;
	fs.flush=()=>new Promise(resolve=>{done=resolve});
	assert.equal(call(fs,21,t).value,0);
	let ack=false;
	const sync=call(fs,21,h).then(r=>{ack=true;return r});
	await Promise.resolve(); assert.equal(ack,false);
	done(); assert.deepEqual(await sync,{value:0});
	fs.flush=async()=>{throw Error('transaction aborted')};
	assert.deepEqual(await call(fs,21,h),{value:-29});
	fs.persistent=false;
	fs.closeHandle(h,3);
	assert.equal(call(fs,21,h).value,-8);
});

test('standalone fallocate preserves bytes and file offset and enforces quota and errno',async()=>{
	const fs=new KernelFs({quota:12}); await fs.start();
	fs.page('write','/tmp/a',Uint8Array.of(1,2,3));
	const h=open(fs,'/tmp/a');
	const r=open(fs,'/tmp/a',3,0);
	const dir=open(fs,'/tmp',3,0);
	const allocate=(args,handle=h,pid=3)=>call(fs,22,handle,{mode:0,offset:2,length:6,...args},pid).value;
	call(fs,OP.SEEK,h,{whence:0,offset:1});
	assert.equal(allocate({}),0);
	assert.deepEqual(fs.page('read','/tmp/a'),Uint8Array.of(1,2,3,0,0,0,0,0));
	assert.equal(JSON.parse(new TextDecoder().decode(call(fs,OP.SEEK,h,{whence:1,offset:0}).bytes)).pos,1);
	assert.equal(allocate({offset:0,length:1}),0);
	assert.equal(fs.page('stat','/tmp/a').size,8);
	assert.equal(allocate({offset:8,length:5}),-51);
	assert.equal(allocate({offset:0,length:536870913}),-22);
	assert.equal(allocate({offset:-1}),-28);
	assert.equal(allocate({offset:0.5}),-28);
	assert.equal(allocate({length:0}),-28);
	assert.equal(allocate({offset:Number.MAX_SAFE_INTEGER,length:2}),-28);
	assert.equal(allocate({mode:1}),-58);
	assert.equal(allocate({},dir),-58);
	assert.equal(allocate({},r),-8);
	assert.equal(allocate({},h,4),-8);
	assert.deepEqual(fs.page('read','/tmp/a'),Uint8Array.of(1,2,3,0,0,0,0,0));
	assert.equal(fs.page('statfs','/tmp/a').freeBytes,4);
});
