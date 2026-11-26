const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {encodeScaledRootPng}=require('../../../.parity/vgtk-tests/theme/pixbufPng.js');
const {decodePixbufPng}=require('../../../.parity/vgtk-tests/theme/pixbufPaint.js');
const {scalePixbuf}=require('../../../.parity/vgtk-tests/theme/pixops.js');
test('GDK root thumbnail byte-identical to frozen libpng oracle, calculated from supplied pixels',async()=>{
 const png=await encodeScaledRootPng({width:1280,height:800,rgba:new Uint8Array(1280*800*4),displayName:'Broadway'},256,160);
 assert.equal(png.length,255);
 assert.equal(createHash('sha256').update(png).digest('hex'),'59046badb8fbef6808ca1dc9160d776f30e8dc9917571f69e4656752f1c4b861');
 const shot=await decodePixbufPng(png);assert.equal(shot.width,256);assert.equal(shot.height,160);assert.ok(shot.data.every(v=>v===0));
});
test('root PNG scales actual nonzero straight RGBA and preserves pixels',async()=>{
 const rgba=Uint8Array.from({length:12*9*4},(_,i)=>(i*73+45)&255);
 const source={width:12,height:9,rgba,displayName:'Broadway'};
 const expected=scalePixbuf({width:12,height:9,data:rgba,hasAlpha:true},7,5);
 const decoded=await decodePixbufPng(await encodeScaledRootPng(source,7,5));
 assert.deepEqual(decoded.data,expected.data);
 await assert.rejects(encodeScaledRootPng({...source,rgba:rgba.subarray(1)},7,5),/Invalid GDK root backing/);
});
