import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';
registerHooks({resolve(s,c,n){if(/^\.\/(common|randint|randperm)$/.test(s))return n(s+'.ts',c);return n(s,c);}});
const { main }=await import('./shuf.ts');
test('shuf deterministic random-source and binary output against GNU 9.7',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'vibe-shuf-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const random=Buffer.from(Array.from({length:65536},(_,i)=>(i*71+53)%256));
 await writeFile(join(dir,'random'),random);await writeFile(join(dir,'empty'),Buffer.alloc(0));
 const input=Buffer.from([97,10,255,10,0,10,98,10,99]);await writeFile(join(dir,'input'),input);
 const zero=Buffer.from([97,0,255,0,10,0,98,0,99]);await writeFile(join(dir,'zero'),zero);
 const cases=[['--help'],['--version'],['--bogus'],['-n','bad'],['-i','3-1'],['-i','0-18446744073709551615','-n1'],['-i','18446744073709551616-2'],['-i','1-2','-i','2-3'],['-e','-i','1-2'],['-i','1-2','x'],['a','b'],['-o','a','-o','b'],['--random-source=random','--random-source=empty'],['-n0','--random-source=missing','-e','x'],['--random-source=missing','-e','a'],['--random-source=empty','-e','a','b'],['--random-source=empty','-e','a'],['--random-source=random','-e','a','b','c','d'],['--random-source=random','-e','a','b','c','d','-n2'],['--random-source=random','-e','a','b','c','d','-r','-n20'],['--random-source=random','-e','a','b','c','d','-n3','-n1'],['--random-source=random','-i','5-100','-n10'],['--random-source=random','-i','1-1000000','-n10'],['--random-source=random','-i','18446744073709551610-18446744073709551615'],['--random-source=random','-i','4-5','-r','-n100'],['--random-source=random','-i','3-2'],['--random-source=random','-n1','-r','-e'],['--random-source=random','-n0','-r','-e'],['--random-source=random','input'],['--random-source=random','zero','-z'],['--random-source=random','-n3','input'],['--random-source=random','-n3'],['--random-source=random','-n3','-z','-'],['--random-source=random','-n3','-o','out','input'],['--random-source=random','missing'],['--random-source=random','-e','a','-o','missing/out']];
 for(const argv of cases)await t.test(JSON.stringify(argv),async()=>{
  const native=spawnSync('shuf',argv,{cwd:dir,input:argv.includes('-z')?zero:input,env:{...process.env,LC_ALL:'C'}});
  let stdout=[],outbytes=[];
  const reader=(data,size)=>{let offset=0;return {size,read:async n=>{const b=data.subarray(offset,offset+n);offset+=b.length;return b;},close:async()=>{}};};
  const io={input:async p=>p&&p!=='-'?reader(await readFile(join(dir,p)),BigInt((await readFile(join(dir,p))).length)):reader(argv.includes('-z')?zero:input),random:async(p,bound)=>bound===0n?reader(Buffer.alloc(0)):reader(p?await readFile(join(dir,p)):random),output:async p=>{if(p==='missing/out')await writeFile(join(dir,p),'');return {write:async bytes=>(p?outbytes:stdout).push(Buffer.from(bytes)),close:async()=>{}};}};
  const result=await main(argv,io);
  assert.deepEqual({stdout:Buffer.concat([...stdout,Buffer.from(result.stdout)]),stderr:result.stderr,status:result.status},{stdout:native.stdout,stderr:native.stderr.toString(),status:native.status});
  if(argv.includes('out'))assert.deepEqual(Buffer.concat(outbytes),await readFile(join(dir,'out')));
 });
});
