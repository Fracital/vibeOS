const {test}=require('node:test');
const assert=require('node:assert/strict');
const {captureRootBacking,nativeWindowHints}=require('../../../.parity/vgtk-tests/platform/logoutHost.js');
test('root backing consumer copies actual pixels, never manufactures unavailable backing',async()=>{
 assert.equal(await captureRootBacking({}),undefined);
 const pixels=Uint8Array.of(7,8,9,255);
 const shot=await captureRootBacking({captureRootWindow:()=>({width:1,height:1,rgba:pixels,displayName:'Broadway'})});
 assert.deepEqual(shot.rgba,pixels);assert.notEqual(shot.rgba,pixels);pixels[0]=0;assert.equal(shot.rgba[0],7);
 await assert.rejects(captureRootBacking({captureRootWindow:()=>({...shot,width:2})}),/Invalid GDK root backing/);
});
test('WM hints only forwarded when requested',()=>{
 assert.deepEqual(nativeWindowHints({}),{});
 assert.deepEqual(nativeWindowHints({decorated:false,keepAbove:true}),{decorated:false,keepAbove:true});
});

test('native geometry hint snapshot validates and copies logical client size hints',()=>{
 const source={baseWidth:13,baseHeight:51,minWidth:53,minHeight:69,widthInc:10,heightInc:18};
 const result=nativeWindowHints({geometryHints:source});
 assert.deepEqual(result.geometryHints,source);
 source.widthInc=0;assert.equal(result.geometryHints.widthInc,10);
 assert.throws(()=>nativeWindowHints({geometryHints:source}),/widthInc/);
});
