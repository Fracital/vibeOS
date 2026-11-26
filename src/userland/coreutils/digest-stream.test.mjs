import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createDigest,bits} from './digest-stream.ts';
test('scalar digest streams against native coreutils 9.7',async t=>{
 for(const algo of Object.keys(bits))await t.test(algo,()=>{
  for(const n of [0,1,55,56,63,64,65,111,112,127,128,129,1024,8193]){
   const input=Buffer.from(Array.from({length:n},(_,i)=>(i*73+19)%256));
   for(const length of algo==='blake2b'?[8,128,256,512]:[bits[algo]]){
    const expected=spawnSync('/usr/bin/cksum',['-a',algo,'--raw',...(algo==='blake2b'?['-l',String(length)]:[])],{input});
    assert.equal(expected.status,0,expected.stderr.toString());
    const h=createDigest(algo,length);for(let i=0;i<input.length;i+=17)h.update(input.subarray(i,i+17));const actual=h.finish();
    assert.deepEqual(Buffer.from(actual.bytes),expected.stdout,algo+': '+n+' bytes, '+length+' bits');assert.equal(actual.length,BigInt(n));
   }
  }
 });
});
