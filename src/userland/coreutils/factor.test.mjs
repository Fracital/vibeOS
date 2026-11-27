import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){return s==='./common'?n(s+'.ts',c):n(s,c);}});
const {main}=await import('./factor.ts');
test('factor native integer and arbitrary precision comparisons',async t=>{
 const nums=['0','1','2','4','12','97','4294967297','18446744073709551557','18446744073709551615','1000000016000000063','170141183460469231731687303715884105727','340282366920938463463374607431768211456','9999999967','3215031751','3825123056546413051','+123','0009',' 5','-1','','+','2.0','0x10','abc'];
 const cases=[[nums.slice(0,18),''],[['-h',...nums.slice(0,18)],''],[['--',...nums],''],[[],nums.join(' \n')],[['--help'],''],[['--version'],''],[['--bad'],''],[['-x'],''],[['1','-h','8'],''],[[], '12\t\n 4  8\0x 16'],[['--exponents'],'72 256']];
 for(let i=0;i<cases.length;i++)await t.test(String(i),async()=>{
  const [args,input]=cases[i],b=Buffer.from(input);let pos=0,stdout='';const env={LC_ALL:'C'};
  const native=spawnSync('/usr/bin/factor',args,{env,argv0:'factor',input,timeout:10000});
  const r=await main(args,{read:async n=>{const v=b.subarray(pos,pos+Math.min(n,7));pos+=v.length;return v;},write:async s=>{stdout+=s;}},env);
  assert.deepEqual({...r,stdout:stdout+r.stdout},{stdout:native.stdout.toString(),stderr:native.stderr.toString(),status:native.status});
 });
});
