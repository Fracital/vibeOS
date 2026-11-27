import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {calcLoad,formatLoad,GuestLoadAverage,FIXED_1,EXP} from '../www/kernel-loadavg.mjs';

test('calc_load and Linux decimal rounding equal the compiled C oracle',()=>{
	const dir=mkdtempSync(join(tmpdir(),'vibeos-loadavg-'));
	try{
		const executable=join(dir,'oracle');
		execFileSync('cc',['-std=c11','-O2',fileURLToPath(new URL('./kernel-loadavg-oracle.c',import.meta.url)),'-o',executable]);
		const inputs=[0,1,1,1,0,0,27,32,0,...Array.from({length:1000},(_,i)=>(i*7919)%129),...Array(1000).fill(0)];
		const expected=execFileSync(executable,[],{input:inputs.join('\n')+'\n',encoding:'utf8'}).trim().split('\n');
		let values=[0n,0n,0n];
		for(let i=0;i<inputs.length;i++){
			values=values.map((v,j)=>calcLoad(v,EXP[j],BigInt(inputs[i])*FIXED_1));
			assert.equal(values.map(v=>v+':'+formatLoad(v)).join(' '),expected[i],i);
		}
		assert.equal(expected.length,inputs.length);
	}finally{rmSync(dir,{recursive:true,force:true});}
});
test('measured cadence, decay, no fictitious backfill or unavailable data',()=>{
	const avg=new GuestLoadAverage();
	const snapshot=(running,available=true)=>({running,available});
	assert.equal(avg.sample(0,snapshot(5,false)),false);
	assert.equal(avg.sample(5000,snapshot(2)),true);
	assert.equal(avg.text(2,7,101),'0.16 0.03 0.01 2/7 101\n');
	const first=avg.loads[0];
	avg.sample(6000,snapshot(9));assert.equal(avg.loads[0],first);
	avg.sample(10000,snapshot(2));assert(avg.loads[0]>first);
	const high=avg.loads[0];
	avg.sample(15000,snapshot(0));assert(avg.loads[0]<high);
	avg.sample(30000,snapshot(1));assert.equal(avg.loads[0],calcLoad(0n,EXP[0],FIXED_1));
	assert.equal(avg.sample(35000,snapshot(1,false)),false);
	assert.equal(avg.loads[0],0n);
});

test('proc loadavg is a measured opt-in file, absent with missing coverage',async()=>{
 const {ProcFs}=await import('../www/kernel-proc.mjs');
 const kernel={procs:new Map(),lastPid:101};
 const fs=new ProcFs(kernel,{kernelCounters:true});
 const off=new ProcFs(kernel);
 try{
  assert.equal(off.procAvailable('/proc/loadavg','load1'),false);
  assert.equal(fs.procAvailable('/proc/loadavg','load1'),false);
  fs.guestCpu.snapshot=()=>({available:true,running:1});
  assert.equal(fs.sampleLoad(5000),true);
  for(const field of ['load1','load5','load15','running','total','lastPid'])assert.equal(fs.procAvailable('/proc/loadavg',field),true);
  assert.match(new TextDecoder().decode(fs.readPage('read','/proc/loadavg')),/^0\.08 0\.02 0\.01 1\/0 101\n$/);
  assert.ok(fs.readPage('list','/proc').includes('loadavg'));
  fs.guestCpu.snapshot=()=>({available:false,running:0});
  assert.equal(fs.procAvailable('/proc/loadavg','load1'),false);
  assert.ok(!fs.readPage('list','/proc').includes('loadavg'));
 }finally{fs.close();off.close();}
});
