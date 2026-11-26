import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
const {main}=await import('./free.ts');
const env={LC_ALL:'C',PATH:'/usr/bin:/bin'};
async function port(argv){let output='';const result=await main(argv,{meminfo:()=>readFile('/proc/meminfo','utf8'),sleep:async()=>{},write:async s=>{output+=s;}},env);return {...result,stdout:output+result.stdout};}
test('free procps-ng 4.0.4 byte oracle on stable real system counters',async t=>{
	const cases=[['--help'],['-V'],['--version'],['--blah'],['-Z'],['--human=1'],['--s'],['--count'],['-b','-m'],['-c0'],['-c-1'],['-c2147483648'],['-c','invalid'],['-s0'],['-s','-1'],['-s','.0000001'],['-s','nope'],['operand'],['--peta'],['--pebi'],['--tera'],['--tebi'],['--peta','-L'],['--peta','-l','-w','-t','-v'],['--peta','-L','-c2','-s.001'],['--peta','-c2','-s.001']];
	for(const argv of cases)await t.test(JSON.stringify(argv),async()=>{
		const expected=spawnSync('free',argv,{env});
		assert.deepEqual(await port(argv),{stdout:expected.stdout.toString(),stderr:expected.stderr.toString(),status:expected.status});
	});
});
test('derived counters, rounding, fixed units and repeat output',async()=>{
	const meminfo=`MemTotal: 8192 kB\nMemFree: 2048 kB\nMemAvailable: 4096 kB\nBuffers: 256 kB\nCached: 1024 kB\nSReclaimable: 512 kB\nShmem: 128 kB\nSwapTotal: 2048 kB\nSwapFree: 1024 kB\nCommitLimit: 4096 kB\nCommitted_AS: 5120 kB\n`;
	let output='',sleeps=[];
	await main(['-b','-w','-t','-l','-v','-c2','-s.125'],{meminfo:async()=>meminfo,write:async s=>{output+=s;},sleep:async n=>{sleeps.push(n);}});
	const lines=output.trimEnd().split('\n');
	assert.deepEqual(lines[1].trim().split(/\s+/),['Mem:','8388608','4194304','2097152','131072','262144','1572864','4194304']);
	assert.deepEqual(lines[6].trim().split(/\s+/),['Comm:','4194304','5242880','-1048576']);
	assert.equal(lines[7],'');assert.equal(lines[8],lines[0]);assert.deepEqual(sleeps,[125000]);
});
