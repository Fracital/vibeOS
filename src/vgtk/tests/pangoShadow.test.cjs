const assert=require('node:assert/strict');
const {test}=require('node:test');
const {parsePangoTextShadows,rasterizePangoText,constantLinearBackdrop}=require('../../../.parity/vgtk-tests/theme/paintText.js');
const color=(red,green,blue,alpha=1)=>({red,green,blue,alpha});
test('only opaque constant linear images supply a solid text backdrop',()=>{
 assert.deepEqual(constantLinearBackdrop('linear-gradient(rgb(30, 30, 30), rgb(30, 30, 30))'),color(30/255,30/255,30/255));
 assert.equal(constantLinearBackdrop('linear-gradient(rgb(30, 30, 30), rgb(31, 30, 30))'),undefined);
 assert.equal(constantLinearBackdrop('linear-gradient(rgba(30, 30, 30, 0.5), rgba(30, 30, 30, 0.5))'),undefined);
 assert.equal(constantLinearBackdrop('url(image.png)'),undefined);
 assert.equal(constantLinearBackdrop('repeating-linear-gradient(rgb(30, 30, 30), rgb(30, 30, 30))'),undefined);
});
test('GTK no-blur text shadow parser preserves offset and layer order',()=>{
 assert.deepEqual(parsePangoTextShadows('none'),[]);
 assert.deepEqual(parsePangoTextShadows('rgba(255, 255, 255, 0.77) 0px 1px 0px, rgb(0, 0, 0) -0.5px 2px'),[
  {x:0,y:1,color:color(1,1,1,.77)},{x:-.5,y:2,color:color(0,0,0)}]);
 assert.equal(parsePangoTextShadows('rgb(0, 0, 0) 0px 1px 2px'),undefined);
 assert.equal(parsePangoTextShadows('unknown'),undefined);
 assert.deepEqual(parsePangoTextShadows('rgba(0, 0, 0, 0) 0px 1px 0px'),[]);
});
test('draw shadow layers back to front on one scaled destination before glyphs',()=>{
 const old=global.ImageData;global.ImageData=class {constructor(data,width,height){Object.assign(this,{data,width,height});}};
 try{
  for(const scale of [1,2]){
   const calls=[],fg=color(.2,.3,.4),bg=color(1,1,1),shadows=[{x:0,y:1,color:color(1,1,1,.77)},{x:-.5,y:2,color:color(0,0,0)}];
   let raw;
   const image=rasterizePangoText({draw(target,x,y,c){calls.push({target,x,y,c});}},{width:6,height:5,scale,x:1,y:2,color:fg,backdrop:bg,shadows},v=>raw=v);
   assert.deepEqual(calls.map(({x,y,c})=>({x,y,c})),[{x:.5,y:4,c:shadows[1].color},{x:1,y:3,c:shadows[0].color},{x:1,y:2,c:fg}]);
   assert.ok(calls.every(({target})=>target===calls[0].target&&target.pixels===raw&&target.scale===scale));
   assert.equal(raw.length,6*5*scale*scale*4);assert.ok(raw.every(v=>v===255));
   assert.equal(image.width,6*scale);assert.equal(image.height,5*scale);
  }
 }finally{global.ImageData=old;}
});
