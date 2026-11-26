import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../src/dom/broadwayRootBacking.ts',import.meta.url),'utf8');
const {BroadwayRootBacking}=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'));
test('actual process-local Broadway root allocation follows screen size and scale',()=>{
 const root=new BroadwayRootBacking();
 assert.equal(root.capture(undefined),undefined);
 for(const scale of [1,2]){
  const shot=root.capture({width:1280,height:800,scale});
  assert.equal(shot.width,1280*scale);assert.equal(shot.height,800*scale);
  assert.equal(shot.rgba.length,1280*800*scale*scale*4);assert.equal(shot.displayName,'Broadway');
  assert.equal(createHash('sha256').update(shot.rgba).digest('hex'),scale===1?'830497acdc4cbdebb0fc5a05f65cb02a183648329f3067ac2ed27fbcb0ea3419':'6992296c77327bc9aaab7ca4758501ce5d2bd2e3c1ec7050f400881ed9ffbdcb');
  shot.rgba[0]=255;
  assert.equal(root.capture({width:1280,height:800,scale}).rgba[0],0);
 }
 const resized=root.capture({width:713,height:419,scale:2});
 assert.deepEqual([resized.width,resized.height],[1426,838]);
 assert.equal(resized.rgba.some(Boolean),false);
 assert.equal(root.capture({width:0,height:0,scale:1}),undefined);
 root.dispose();assert.equal(root.capture({width:1280,height:800,scale:1}),undefined);
});
