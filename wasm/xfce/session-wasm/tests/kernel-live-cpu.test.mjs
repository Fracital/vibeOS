import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readLiveCpu,GuestCpuAccounting} from '../www/kernel-counters.mjs';
import {ProcFs} from '../www/kernel-proc.mjs';

function memory(){
	const m=new WebAssembly.Memory({initial:1,maximum:2,shared:true});
	const v=new BigUint64Array(m.buffer,8,513);
	return {m,v,cpuLive:{memory:m,ptr:8,count:128}};
}
test('live ABI includes current interval, completed slots and reuse; rejects lost or torn coverage',()=>{
	const {m,v}=memory();
	v[2]=150n;v[3]=1000n;v[4]=1n;
	v[6]=250n;
	assert.deepEqual(readLiveCpu(m,8,128,2000),{busy:1400,runnable:1,claimed:1});
	v[3]=0n;v[2]=1150n;v[4]=0n;
	assert.deepEqual(readLiveCpu(m,8,128,3000),{busy:1400,runnable:0,claimed:0});
	v[3]=3000n;v[4]=1n;
	assert.equal(readLiveCpu(m,8,128,3200).busy,1600);
	v[1]=1n;assert.equal(readLiveCpu(m,8,128,3200),null);v[1]=2n;
	v[0]=1n;assert.equal(readLiveCpu(m,8,128,3200),null);v[0]=0n;
	assert.equal(readLiveCpu(m,3,128,3200),null);
	assert.equal(readLiveCpu(m,8,127,3200),null);
	m.grow(1);assert.equal(readLiveCpu(m,8,128,3200).busy,1600);
});
test('guest accounting deduplicates queue and running worker, preserves exec/exit, fails closed for old ABI',()=>{
	const a=memory(),b=memory();
	let now=20000;
	const proc={pid:10,cpuLive:a.cpuLive,inbox:{memory:a.m},systemMicros:12000};
	const kernel={procs:new Map([[10,proc]]),scheduler:{queues:new Map([[10,{}]])}};
	const acct=new GuestCpuAccounting(kernel,()=>now);
	a.v[3]=10000n;a.v[4]=1n;
	assert.deepEqual(acct.snapshot(),{user:10000,system:12000,running:1,available:true,observed:true,complete:true});
	proc.stopped=true;assert.equal(acct.snapshot().running,0);proc.stopped=false;
	acct.exec(proc);proc.cpuLive=b.cpuLive;proc.inbox.memory=b.m;b.v[2]=5000n;
	assert.equal(acct.sample(proc).busy,15000);
	kernel.procs.set(11,{pid:11,inbox:{memory:b.m}});
	assert.equal(acct.snapshot().available,false);kernel.procs.delete(11);
	assert.equal(acct.retire(proc),15000);proc.exited=true;
	assert.equal(acct.snapshot().user,15000);assert.equal(acct.snapshot().system,12000);
});
test('opt-in proc fields scoped, no fabricated physical core/RSS; default unchanged',()=>{
	const {m,v,cpuLive}=memory();
	v[2]=120000n;
	const proc={pid:101,name:'probe',ppid:0,pgid:101,sid:101,inbox:{memory:m},heapMax:131072,cpuLive,systemMicros:20000,started:Date.now()};
	const kernel={procs:new Map([[101,proc]]),nextPid:102,spawnCount:1,fs:{mounts:()=>[]}};
	for(const kernelCounters of [false,true]){
		const fs=new ProcFs(kernel,{kernelCounters,uname:{},bootTime:Date.now()-1000});
		const path='/proc/101/stat',text=new TextDecoder().decode(fs.readPage('read',path));
		const fields=text.slice(text.lastIndexOf(')')+2).split(' ');
		assert.equal(fields[21],'1');
		assert.equal(fs.procAvailable(path,'physical_rss'),false);
		assert.equal(fs.procAvailable(path,'guest_wasm_rss'),kernelCounters);
		assert.equal(fs.procAvailable('/proc/stat','kernel_counters'),kernelCounters);
		assert.equal(fs.procAvailable('/proc/stat','user'),kernelCounters);
		assert.equal(fs.procAvailable('/proc/stat','cpu0'),false);
		for(const f of ['nice','irq','iowait','softirq','steal'])assert.equal(fs.procAvailable('/proc/stat',f),false);
		if(kernelCounters){
			assert.equal(fields[11],'12');assert.equal(fields[12],'2');
			assert.match(fs.statText(),/^cpu  12 0 2 /);assert.doesNotMatch(fs.statText(),/^cpu\d/m);
			assert.equal(fs.procAvailable(path,'utime'),true);
			kernel.procs.set(102,{pid:102,inbox:{memory:m}});
			assert.equal(fs.procAvailable('/proc/stat','user'),false);
			kernel.procs.delete(102);
		}
	}
});
