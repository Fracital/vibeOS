const assert=require('node:assert/strict');
const {test}=require('node:test');
const {gtkRenderLine}=require('../../../.parity/vgtk-tests/theme/gtkDrawingPaint.js');
const {TsCairoRasterizer}=require('../../../.parity/vgtk-tests/theme/cairoRasterizerTs.js');
test('GTK square-capped separator preserves opaque Cairo endpoint coverage at both scales',()=>{
 for(const scale of [1,2]){
  const cr=new TsCairoRasterizer().createSurface(8,48,scale);
  try{
   cr.setSourceRgb(53/255,53/255,53/255);cr.paint();
   gtkRenderLine(cr,[238/255,238/255,236/255,1],3.5,48*.15,3.5,48*.85);
   const data=cr.readRgba(),w=8*scale;
   const pixel=(x,y)=>Array.from(data.slice((y*w+x)*4,(y*w+x)*4+4));
   const edge=scale===1?[127,127,126,255]:[165,165,164,255];
   for(const x of [4*scale-1,4*scale]){
    assert.deepEqual(pixel(x,Math.floor(48*.15*scale)),edge);
    assert.deepEqual(pixel(x,Math.ceil((48*.85+1)*scale)-1),edge);
    assert.deepEqual(pixel(x,24*scale),scale===1?[145,145,144,255]:[238,238,236,255]);
   }
   assert.deepEqual(pixel(0,0),[53,53,53,255]);
  }finally{cr.dispose();}
 }
});
