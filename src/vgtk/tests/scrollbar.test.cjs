const {test}=require('node:test');
const assert=require('node:assert/strict');
const {scrollbarAllocation}=require('../../../.parity/vgtk-tests/widgets/scrollbar.js');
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
