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
