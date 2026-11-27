const {test}=require('node:test');
const assert=require('node:assert/strict');
const {scrollbarAllocation,scrollbarGadgetCrossAllocation}=require('../../../.parity/vgtk-tests/widgets/scrollbar.js');
test('GtkRange allocation uses nonzero lower bound and integer page fraction',()=>{
 assert.deepEqual(scrollbarAllocation(10,110,20,30,200,24),{size:40,position:40});
 assert.deepEqual(scrollbarAllocation(10,110,20,90,200,24),{size:40,position:160});
 assert.deepEqual(scrollbarAllocation(10,110,0,110,100,24),{size:24,position:76});
 assert.deepEqual(scrollbarAllocation(0,0,0,0,100,24),{size:100,position:0});
 assert.deepEqual(scrollbarAllocation(0,100,200,0,100,24),{size:100,position:0});
 assert.deepEqual(scrollbarAllocation(0,100,20,0,10,24),{size:10,position:0});
});

test('GtkScrolledWindow content placement sets correct scrollbar side including RTL',()=>{
 const {scrollbarPlacementSide}=require('../../../.parity/vgtk-tests/widgets/scrollbarPlacement.js');
 for(const [corner,vertical,horizontal] of [
  ['top-left','right','bottom'],['top-right','left','bottom'],
  ['bottom-left','right','top'],['bottom-right','left','top'],
 ]){
  assert.equal(scrollbarPlacementSide('vertical',corner),vertical);
  assert.equal(scrollbarPlacementSide('vertical',corner,true),vertical==='right'?'left':'right');
  assert.equal(scrollbarPlacementSide('horizontal',corner),horizontal);
  assert.equal(scrollbarPlacementSide('horizontal',corner,true),horizontal);
 }
});

test('GTK slider margin-box travel is independent of transparent border overhang',()=>{
 const top=scrollbarAllocation(0,41,24,0,458,46),bottom=scrollbarAllocation(0,41,24,17,458,46);
 assert.deepEqual(top,{size:268,position:0});assert.deepEqual(bottom,{size:268,position:190});
 // Adwaita: margin -1, transparent border 4 on either side.
 assert.equal(top.size-2*(-1+4),262);
 assert.deepEqual(scrollbarGadgetCrossAllocation(14,14),{size:14,position:0});
 assert.deepEqual(scrollbarGadgetCrossAllocation(11,14),{size:14,position:-2});
});
