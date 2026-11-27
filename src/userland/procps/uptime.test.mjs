import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
const {main}=await import('./uptime.ts');
const env={LC_ALL:'C',PATH:'/usr/bin:/bin',TZ:'UTC'};
const localtime=seconds=>{const d=new Date(seconds*1000);return {year:d.getUTCFullYear(),month:d.getUTCMonth()+1,day:d.getUTCDate(),hour:d.getUTCHours(),minute:d.getUTCMinutes(),second:d.getUTCSeconds()};};
const io={uptime:()=>readFile('/proc/uptime','utf8'),users:async()=>Number(spawnSync('loginctl',['list-sessions','--no-legend'],{env}).stdout.toString().trim().split('\n').filter(line=>line.trim().split(/\s+/)[5]!=='manager'&&line.trim()).length),loadavg:async()=>(await readFile('/proc/loadavg','utf8')).split(' ').slice(0,3).map(Number),now:()=>Date.now()/1000,localtime};
test('uptime procps-ng 4.0.4 CLI and pretty byte oracle',async t=>{
	for(const argv of [['--help'],['-h'],['--version'],['-V'],['--nope'],['-Z'],['--pretty=1'],['operand'],['-p','operand'],['--'],['-p'],['--pretty'],['--pr'],['-ps'],['-s'],['--since'],['-s','--bad']])await t.test(JSON.stringify(argv),async()=>{
		// Since time may vary by a second due to independent clock readings.
		// Compare against both immediately adjacent native invocations.
		const before=spawnSync('uptime',argv,{env}),actual=await main(argv,io,env),after=spawnSync('uptime',argv,{env});
		const expected=[before,after].map(x=>({stdout:x.stdout.toString(),stderr:x.stderr.toString(),status:x.status}));
		assert.ok(expected.some(x=>JSON.stringify(x)===JSON.stringify({stdout:actual.stdout,stderr:actual.stderr,status:actual.status})),JSON.stringify({actual,expected}));
	});
});
test('pretty thresholds and full formatting (source fixture)',async()=>{
	const fixture={...io,uptime:async()=> '90061.2 0',users:async()=>1,loadavg:async()=>[1.2,3,4.56],now:()=>0};
	assert.equal((await main([],fixture)).stdout,' 00:00:00 up 1 day,  1:01,  1 user,  load average: 1.20, 3.00, 4.56\n');
	assert.equal((await main(['-p'],fixture)).stdout,'up 1 day, 1 hour, 1 minute\n');
	assert.equal((await main(['-p'],{...fixture,uptime:async()=> '60 0'})).stdout,'up \n');
	assert.equal((await main(['-p'],{...fixture,uptime:async()=> '3600 0'})).stdout,'up 60 minutes\n');
});
