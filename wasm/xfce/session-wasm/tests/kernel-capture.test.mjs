import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ProcKernel} from '../www/proc-kernel.mjs';

const spec=name=>({path:'/bin/'+name,argv:[name],envp:[],cwd:'/tmp'});
const turn=()=>new Promise(resolve=>setTimeout(resolve,0));
test('capture uses distinct pipes and waits for inherited writer EOF after parent exits', {timeout:5000},async()=>{
	const workers=[];
	const k=new ProcKernel({programs:{parent:{},child:{}},log:()=>{},workerFactory:()=>({
		postMessage(init){workers.push(init);},terminate(){}
	})});
	let done=false;
	const capture=k.spawnCapture(spec('parent')).then(result=>{done=true;return result;});
	const parent=workers[0];
	const proc=k.procs.get(parent.pid);
	const child=k.spawn({...spec('child'),ppid:parent.pid,fds:parent.fds});
	const out=parent.fds.find(f=>f.fd===1),err=parent.fds.find(f=>f.fd===2),input=parent.fds.find(f=>f.fd===0);
	assert.equal(k.endpoints.get(input.id).obj.read(k.endpoints.get(input.id),1,true).value,0);
	k.kcall(proc,{op:2,a:out.id,bytes:Uint8Array.of(0,255,10),token:1});
	k.reap(proc,7,0);
	await turn();
	assert.equal(done,false);
	const c=k.procs.get(child);
	k.kcall(c,{op:2,a:err.id,bytes:Uint8Array.of(9,13,10),token:1});
	k.kcall(c,{op:2,a:out.id,bytes:new Uint8Array(150000).fill(42),token:2});
	await turn();
	k.reap(c,0,0);
	const r=await capture;
	assert.equal(r.status,7<<8);
	assert.equal(r.stdout.length,150003);
	assert.deepEqual(r.stdout.slice(0,3),Uint8Array.of(0,255,10));
	assert.ok(r.stdout.slice(3).every(b=>b===42));
	assert.deepEqual(r.stderr,Uint8Array.of(9,13,10));
	assert.equal(k.endpoints.size,0);
});
test('capture abort kills the owned process group and releases descriptors', {timeout:5000},async()=>{
	let parent;
	const k=new ProcKernel({programs:{parent:{}},log:()=>{},workerFactory:()=>({postMessage(init){parent=init;},terminate(){}})});
	const signal=new AbortController();
	const promise=k.spawnCapture(spec('parent'),signal.signal);
	const pid=parent.pid;
	signal.abort();
	await assert.rejects(promise,{name:'AbortError'});
	assert.equal(await k.exited(pid),9);
	assert.equal(k.endpoints.size,0);
	await assert.rejects(k.spawnCapture(spec('parent'),signal.signal),{name:'AbortError'});
});
