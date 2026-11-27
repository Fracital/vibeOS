import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runGate} from './leak-gate.mjs';
test('only the exact compiled btop guest interface path is exempt; nearby relay names remain watched',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'vibeos-interface-exposure-'));
 try{
  await writeFile(join(dir,"index.html"),"<!doctype html><title>Leak scan fixture</title>");
  for(const [path,bytes] of [
   ['native/session/btop.wasm','\0/sys/class/net/wisp0\0\0wisp\0\0/sys/class/net/wisp01\0'],
   ['native/v/0123456789abcdef/btop.wasm','\0/sys/class/net/wisp0\0'],
   ['native/session/other.wasm','\0/sys/class/net/wisp0\0'],
  ]){
   await mkdir(join(dir,path,'..'),{recursive:true});
   await writeFile(join(dir,path),Buffer.from(bytes));
  }
  const result=await runGate(dir);
  const scan=result.scan;
  assert.equal(scan.covered.length,2);
  assert(scan.covered.every(x=>x.value==='\0/sys/class/net/wisp0\0'&&x.count===1));
  assert.equal(scan.leaks.length,3);
  assert.equal(scan.leaks.filter(x=>x.startsWith('native/session/btop.wasm: "wisp"')).length,2);
  assert.equal(scan.leaks.filter(x=>x.startsWith('native/session/other.wasm:')).length,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});
