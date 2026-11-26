import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {main} from './vmstat.ts';
const env={LC_ALL:'C',PATH:'/usr/bin:/bin',TZ:'UTC'};
const parse=txt=>Object.fromEntries(txt.trim().split('\n').map(s=>{const [k,v]=s.trim().split(/\s+/);return [k.replace(/:$/,''),BigInt(v||0)];}));
const sample=async()=>{
 const [stat,mem,vm,uptime]=await Promise.all(['/proc/stat','/proc/meminfo','/proc/vmstat','/proc/uptime'].map(p=>readFile(p,'utf8')));
 const s=parse(stat),m=parse(mem),v=parse(vm);
 return {cpu:stat.split('\n')[0].trim().split(/\s+/).slice(1,11).map(BigInt),running:s.procs_running,blocked:s.procs_blocked,interrupts:s.intr,contextSwitches:s.ctxt,boot:s.btime,forks:s.processes,mem:{total:m.MemTotal,used:m.MemTotal-m.MemAvailable,active:m.Active,inactive:m.Inactive,free:m.MemFree,buffers:m.Buffers,cache:m.Cached+m.SReclaimable,swapTotal:m.SwapTotal,swapUsed:m.SwapTotal-m.SwapFree,swapFree:m.SwapFree},pgpgin:v.pgpgin,pgpgout:v.pgpgout,pswpin:v.pswpin,pswpout:v.pswpout,uptime:Number(uptime.split(' ')[0]),pageKiB:BigInt(Number(spawnSync('getconf',['PAGESIZE']).stdout.toString())/1024)};
};
const fixture={cpu:[100n,0n,20n,80n,0n,0n,0n,0n,0n,0n],running:2n,blocked:0n,interrupts:1000n,contextSwitches:2000n,boot:1234n,forks:100n,mem:{total:8192n,used:4096n,active:1024n,inactive:512n,free:2048n,buffers:128n,cache:256n,swapTotal:1024n,swapUsed:512n,swapFree:512n},pgpgin:200n,pgpgout:300n,pswpin:10n,pswpout:20n,uptime:100,pageKiB:4n};
function provider(overrides={}){let output='',sleeps=[];return {io:{sample:async()=>fixture,forks:async()=>fixture.forks,disks:async()=>[],slabs:async()=>[],rows:()=>24,timestamp:()=> '2026-11-26 00:00:00',timezone:()=> 'UTC',sleep:async n=>{sleeps.push(n);},write:async s=>{output+=s;},...overrides},output:()=>output,sleeps};}
test('vmstat native CLI and missing partition',async t=>{
 const cases=[['--help'],['-h'],['--version'],['-V'],['--bad'],['-Z'],['-S','x'],['-S'],['--unit'],['--active=x'],['0'],['4294967296'],['foo'],['1','foo'],['1','2','3'],['-sd'],['--disk','--slabs'],['-p','/dev/nonexistent-vibeos']];
 for(const argv of cases)await t.test(JSON.stringify(argv),async()=>{
  const native=spawnSync('vmstat',argv,{env});const p=provider();const r=await main(argv,p.io,env);assert.deepEqual({...r,stdout:p.output()+r.stdout},{stdout:native.stdout.toString(),stderr:native.stderr.toString(),status:native.status});
 });
});
test('live native headings and stable summary fields from real proc counters',async t=>{
 for(const argv of [[],['-w'],['-a'],['-t'],['-wat'],['-S','M'],['-s'],['-s','-S','M'],['-f']])await t.test(JSON.stringify(argv),async()=>{
  const native=spawnSync('vmstat',argv,{env});const s=await sample();const p=provider({sample:async()=>s,forks:async()=>s.forks});const r=await main(argv,p.io,env);assert.equal(r.status,native.status);assert.equal(r.stderr,native.stderr.toString());const a=p.output().trimEnd().split('\n'),b=native.stdout.toString().trimEnd().split('\n');
  if(argv.includes('-s')){assert.equal(a.length,b.length);assert.deepEqual(a.map(l=>l.replace(/^\s*\d+ /,'')),b.map(l=>l.replace(/^\s*\d+ /,'')));assert.equal(a[0],b[0]);assert.equal(a[7],b[7]);assert.equal(a[26],b[26]);}
  else if(argv.includes('-f')){assert.match(a[0],/^\s*\d+ forks$/);assert.ok(BigInt(a[0].trim().split(' ')[0])>=BigInt(b[0].trim().split(' ')[0]));}
  else {assert.deepEqual(a.slice(0,2),b.slice(0,2));assert.equal(a[2].trim().split(/\s+/).length,b[2].trim().split(/\s+/).length);}
 });
});
test('source fixture: initial rates, deltas, header suppression and summaries',async()=>{
 const next={...fixture,cpu:[120n,0n,30n,150n,0n,0n,0n,0n,0n,0n],pgpgin:240n,pgpgout:320n,pswpin:12n,pswpout:24n,interrupts:1100n,contextSwitches:2200n};let i=0;
 const p=provider({sample:async()=>i++?next:fixture});assert.equal((await main(['-n','2','2'],p.io)).status,0);const rows=p.output().trimEnd().split('\n');assert.deepEqual(rows[2].trim().split(/\s+/),['2','0','512','2048','128','256','0','0','2','3','10','10','50','10','40','0','0','0']);assert.deepEqual(rows[3].trim().split(/\s+/),['2','0','512','2048','128','256','4','8','20','10','50','100','20','10','70','0','0','0']);assert.deepEqual(p.sleeps,[2]);
 const p2=provider();assert.equal((await main(['-s'],p2.io)).status,0);assert.match(p2.output(),/^\s+8192 K total memory\n/);assert.match(p2.output(),/\s+100 forks\n$/);
});
test('disk and slab formatting from explicit fixtures',async()=>{
 const disk={name:'sda',disk:true,reads:1n,readMerged:2n,readSectors:3n,readTime:4n,writes:5n,writeMerged:6n,writeSectors:7n,writeTime:8n,io:0n,ioTime:9000n,weightedTime:10000n};
 const p=provider({disks:async()=>[disk,{...disk,name:'sda1',disk:false}]});assert.equal((await main(['-D'],p.io)).status,0);assert.match(p.output(),/^\s+1 disks\n\s+1 partitions\n/);assert.match(p.output(),/\s+10 milli weighted IO\n$/);
 const p2=provider({disks:async()=>[disk]});assert.equal((await main(['-p','/dev/sda'],p2.io)).status,0);assert.deepEqual(p2.output().trimEnd().split('\n')[1].trim().split(/\s+/),['1','3','5','7']);
 const p3=provider({slabs:async()=>[{name:'z',active:1n,total:2n,size:3n,perSlab:4n},{name:'a',active:5n,total:6n,size:7n,perSlab:8n}]});assert.equal((await main(['-m'],p3.io)).status,0);assert.match(p3.output(),/\na\s+5\s+6\s+7\s+8\nz/);
});
