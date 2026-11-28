// The actual renderer selection seam, not a second backend selector.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {selectGuestTextModule,guestGlyphCompositor}=await import(pathToFileURL(resolve(process.argv[2]??'.','guestTextBackend.js')).href);
const native={native:true},js={js:true},env={LANG:'C'};
let nativeCalls=0,tsCalls=0;
const loadNative=async()=>{nativeCalls++;return native;};
const loadTs=async()=>{tsCalls++;return {createTsGuestTextModule(compositor,e){
 assert.equal(compositor,guestGlyphCompositor);assert.equal(e,env);
 assert.equal(compositor.solid(1,0,0,.5),0x80800000);
 assert.equal(compositor.over(0xff000000,0x80800000,255),0xff800000);
 return js;
}};};
// Only the explicit wasm selectors load the wasm module; nothing else does.
for(const search of ['?vgtk-text=wasm','?native-all=0','?wm=1&native-all=0&native-thunar=1'])
 assert.equal(await selectGuestTextModule(search,loadNative,loadTs,env),native);
assert.equal(nativeCalls,3);assert.equal(tsCalls,0);
for(const search of ['','?vgtk-text=js','?vgtk-text=JS','?vgtk-text=1','?native-all=1','?native-all=0&vgtk-text=js'])
 assert.equal(await selectGuestTextModule(search,loadNative,loadTs,env),js);
assert.equal(tsCalls,6);assert.equal(nativeCalls,3);
await assert.rejects(()=>selectGuestTextModule('',loadNative,undefined,env),/TypeScript Pango module is absent/);
await assert.rejects(()=>selectGuestTextModule('',loadNative,async()=>({}),env),/Invalid TypeScript Pango module/);
assert.equal(nativeCalls,3);
const pixels=new Uint8Array(24);pixels.fill(0x55,8,12);pixels.fill(0x55,20,24);
guestGlyphCompositor.fillPath({pixels,width:2,height:2,stride:12,scale:2},[[[0,0],[1,0],[1,1],[0,1]]],[1,0,0,.5],0);
assert.deepEqual([...pixels],[0,0,128,128,0,0,128,128,85,85,85,85,0,0,128,128,0,0,128,128,85,85,85,85]);
console.log('TS text by default, wasm for vgtk-text=wasm and native-all=0, lazy module loading, no fallback, Pixman bindings: PASS');
