const assert=require('node:assert/strict');
const {test}=require('node:test');
const {pangoInkSurface,cssColor}=require('../../../.parity/vgtk-tests/theme/paintText.js');
test('GtkLabel unions translated ink and logical clip without changing allocation',()=>{
 assert.deepEqual(pangoInkSurface(59,17,0,0,{x:-1,y:3,width:60,height:12}),{left:-1,top:0,width:60,height:17});
 assert.deepEqual(pangoInkSurface(10,12,2,3,{x:-4,y:-5,width:16,height:18}),{left:-2,top:-2,width:16,height:18});
 assert.deepEqual(pangoInkSurface(10,12,0,0,{x:2,y:3,width:5,height:6}),{left:0,top:0,width:10,height:12});
 assert.deepEqual(pangoInkSurface(10,12,0,0,{x:-2,y:-3,width:0,height:0}),{left:0,top:0,width:10,height:12});
});

test('Pango color parser accepts computed sRGB color-mix serialization',()=>{
 assert.deepEqual(cssColor('color(srgb 0.1 0.2 0.3 / 0.55)'),{red:.1,green:.2,blue:.3,alpha:.55});
 assert.deepEqual(cssColor('rgba(51, 102, 153, 0.55)'),{red:.2,green:.4,blue:.6,alpha:.55});
 assert.equal(cssColor('color(display-p3 0.1 0.2 0.3)'),undefined);
});
