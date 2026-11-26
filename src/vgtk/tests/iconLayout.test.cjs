const {test}=require('node:test');
const assert=require('node:assert/strict');
const {layoutIcons}=require('../../../.parity/vgtk-tests/widgets/iconLayout.js');
const cell=(width,height)=>({width,height,xpad:0,ypad:0,xalign:0.5,yalign:0.5});
const o={width:200,height:64,itemWidth:-1,columns:-1,margin:3,focus:1,spacing:2,rowSpacing:0,columnSpacing:6,horizontal:true,columnMajor:true,rtl:false};
test('column major uses tallest cell and per-column renderer maxima, not the DOM grid track width',()=>{
 const req=[{cells:[cell(16,20),cell(30,17)]},{cells:[cell(16,20),cell(60,17)]},{cells:[cell(16,20),cell(10,17)]},{cells:[cell(16,20),cell(20,17)]}];
 const r=layoutIcons(req,o);
 assert.equal(r.rows,2);assert.equal(r.cols,2);
 assert.deepEqual(r.items.map(a=>[a.x,a.y,a.width,a.height]),[[3,5,78,20],[3,27,78,20],[88,5,38,20],[88,27,38,20]]);
 assert.equal(r.width,136);assert.equal(r.height,52);
});
test('row major reserves widest item and tallest cell per row and mirrors RTL',()=>{
 const req=[{cells:[cell(20,10),cell(30,15)]},{cells:[cell(20,15),cell(40,17)]},{cells:[cell(20,10),cell(30,12)]}];
 const r=layoutIcons(req,{...o,columnMajor:false,horizontal:false,width:104,itemWidth:40,rtl:true,rowSpacing:6});
 assert.equal(r.cols,2);assert.equal(r.rows,2);assert.equal(r.items[0].height,34);assert.equal(r.items[0].x,60);assert.equal(r.items[1].x,12);
 assert.equal(r.items[2].row,1);
});
