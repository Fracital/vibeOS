const {test}=require('node:test');
const assert=require('node:assert/strict');
const {clientRasterFromRgba,activeClientRoots,needsClientRaster,publishClientRgba,getClientRaster,clearClientRaster}=require('../../../.parity/vgtk-tests/theme/clientPaintRaster.js');
const {ClientPaintGroup}=require('../../../.parity/vgtk-tests/theme/clientPaintGroup.js');

test('renderer-owned RGBA converts to Cairo premultiplied BGRA at both scales',()=>{
 for(const scale of [1,2]){
  const width=2*scale,height=2*scale;
  const data=new Uint8ClampedArray(width*height*4);
  for(let i=0;i<data.length;i+=4)data.set([246,245,244,i===0?255:128],i);
  const raw=clientRasterFromRgba(data);
  assert.deepEqual([...raw.slice(0,8)],[244,245,246,255,122,123,123,128]);
  const group=new ClientPaintGroup(width,height);
  const rect={x:0,y:0,width,height};
  group.compose([{kind:'solid',rect,rgba:[1,1,1,1]},{kind:'raster',rect,pixels:raw,stride:width*4}]);
  assert.deepEqual([...group.readPixels().slice(0,8)],[244,245,246,255,249,250,250,255]);
 }
 assert.throws(()=>clientRasterFromRgba(new Uint8Array(3)));
});
test('publish only into an opted-in root, replace and clear raster ownership',()=>{
 const root={parentElement:null},canvas=Object.assign(new EventTarget(),{parentElement:root,width:1,height:1});
 let events=0;canvas.addEventListener('vgtk:client-raster',()=>events++);
 const data=new Uint8Array([1,2,3,255]);
 publishClientRgba(canvas,data);assert.equal(getClientRaster(canvas),undefined);
 activeClientRoots.add(root);assert.equal(needsClientRaster(canvas),true);
 publishClientRgba(canvas,data);data[0]=9;
 assert.deepEqual([...getClientRaster(canvas).pixels],[3,2,1,255]);
 publishClientRgba(canvas,data);assert.deepEqual([...getClientRaster(canvas).pixels],[3,2,9,255]);
 clearClientRaster(canvas);assert.equal(getClientRaster(canvas),undefined);assert.equal(events,3);
 activeClientRoots.delete(root);assert.equal(needsClientRaster(canvas),false);
});
