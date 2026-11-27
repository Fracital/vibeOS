const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {gtkPopupPixels,parsePopupShadows}=require('../../../.parity/vgtk-tests/theme/gtkPopupPaint.js');
const {popupSolidBackground}=require('../../../.parity/vgtk-tests/theme/pixbufPaint.js');
const corners=Array(4).fill([5,5]),transparent=[0,0,0,0],white=[1,1,1,1];
const menu={corners,borderWidths:[0,0,0,0],borderColors:Array(4).fill(transparent),background:white,backdrop:transparent,backgroundClip:'border-box',backgroundOrigin:'padding-box'};
const shadows=parsePopupShadows('rgba(0, 0, 0, 0.2) 0px 1px 2px 0px, rgba(0, 0, 0, 0.13) 0px 0px 0px 1px');
test('Adwaita Broadway popup shadow ring and menu corners match retained native raw surfaces',()=>{
 // Native Thunar 4.21.7 / GTK 3.24.49, port-thunar native-ring-chromium-1x,
 // raw GDK surface: hash only shadow ring and four 5x5 corner regions.
 for(const [width,height,expected] of [[140,95,'09459132c42c79abeac4a90cead5cdf0cec3ef91c30cda8b3c9485c2d063a13e'],[138,70,'f0d555b31a9797f2be3c6ed2c0f72a49aa779b4b27e603b8b37c281f0ec5701c']]){
  const box={x:6,y:5,width:width-12,height:height-12};
  const rgba=gtkPopupPixels(width,height,1,box,corners,menu,shadows),hash=createHash('sha256');
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
   const inside=x>=6&&x<width-6&&y>=5&&y<height-7,corner=inside&&(x<11||x>=width-11)&&(y<10||y>=height-12);
   if(!inside||corner)hash.update(rgba.subarray((y*width+x)*4,(y*width+x)*4+4));
  }
  assert.equal(hash.digest('hex'),expected);
  const twice=gtkPopupPixels(width,height,2,box,corners,menu,shadows);
  assert.equal(twice.length,width*height*16);
  assert.deepEqual([...twice.slice(0,4)],[0,0,0,0]);
  assert.deepEqual([...twice.slice((2*width*20+20)*4,(2*width*20+20)*4+4)],[255,255,255,255]);
 }
});
test('popup shadow style parsing preserves CSS list order and rejects unsupported values',()=>{
 assert.equal(shadows.length,2);assert.equal(shadows[0].radius,2);assert.equal(shadows[1].spread,1);
 assert.equal(parsePopupShadows('rgba(0,0,0,.2) 0px 0px 2px inset'),undefined);
 assert.equal(parsePopupShadows('rgba(0,0,0,.2) 0px 0px .5px'),undefined);
 assert.deepEqual(parsePopupShadows('none'),[]);
 assert.throws(()=>gtkPopupPixels(140,95,1,{x:-1,y:5,width:128,height:83},corners,menu,shadows));
});
test('popup backdrop admits the actual icon rectangle, not its corner-adjacent row',()=>{
 const style={borderTopLeftRadius:'5px',borderTopRightRadius:'5px',borderBottomRightRadius:'5px',borderBottomLeftRadius:'5px'};
 const node={getAttribute:()=> 'rgb(255, 255, 255)',getBoundingClientRect:()=>({left:215,top:206,right:343,bottom:289})};
 const original=global.getComputedStyle;
 try{
  global.getComputedStyle=()=>style;
  assert.equal(popupSolidBackground(node,{left:221,top:214,right:237,bottom:230}),'rgb(255, 255, 255)');
  assert.equal(popupSolidBackground(node,{left:215,top:210,right:343,bottom:235}),undefined);
  assert.equal(popupSolidBackground(node,{left:214,top:214,right:230,bottom:230}),undefined);
  assert.equal(popupSolidBackground(node,{left:337,top:275,right:343,bottom:289}),undefined);
 }finally{if(original===undefined)delete global.getComputedStyle;else global.getComputedStyle=original;}
});
