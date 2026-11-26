import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){return s==='./common'?n(s+'.ts',c):n(s,c);}});
const {main}=await import('./tsort.ts');
test('tsort native graph ordering and cycle diagnostics',async t=>{
 const graphs=['','a a','a b','b c a c','a b a c','a b a b','a b b a','a b b c c a','a b b c c b c d','z y y z a b b a','a b b c c d d a e d','a b c','a\rb c','a\x0bb c','a\0z b','\t a\n b\n','a a z z f f','a z b y c x','a b b a b c c b'];
 let seed=31;for(let i=0;i<60;i++){let s='';for(let j=0;j<12;j++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const a=String.fromCharCode(97+(seed>>>16)%8);seed=(Math.imul(seed,1664525)+1013904223)>>>0;const b=String.fromCharCode(97+(seed>>>16)%8);s+=a+' '+b+'\n';}graphs.push(s);}
 const cases=[...graphs.map(g=>[[],g]),[['--help'],''],[['--version'],''],[['--bad'],''],[['-x'],''],[['-','x'],''],[['--','-'],'a b']];
 for(let i=0;i<cases.length;i++)await t.test(String(i),async()=>{
  const [args,g]=cases[i],input=Buffer.from(g);let pos=0;const io={read:async n=>{const b=input.subarray(pos,pos+Math.min(n,3));pos+=b.length;return b;},open:async()=>{throw Object.assign(Error(),{code:'ENOENT'});}};
  const native=spawnSync('/usr/bin/tsort',args,{env:{LC_ALL:'C'},argv0:'tsort',input,timeout:2000});
  const r=await main(args,io);assert.deepEqual(r,{stdout:native.stdout.toString(),stderr:native.stderr.toString(),status:native.status});
 });
});
