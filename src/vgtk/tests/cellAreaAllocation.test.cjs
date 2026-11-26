const {test}=require('node:test');
const assert=require('node:assert/strict');
const {allocateCellArea}=require('../../../.parity/vgtk-tests/widgets/cellAreaAllocation.js');
const r=(minimum,natural,expand=false,visible=true)=>({minimum,natural,expand,visible});
test('natural requisitions are satisfied before an expanding group receives surplus',()=>{
 const requests=[r(10,50),r(10,20,true)];
 assert.deepEqual(allocateCellArea(requests,100,2),[50,48]);
 assert.deepEqual(allocateCellArea(requests,35,2),[16,17]);
 assert.deepEqual(allocateCellArea(requests,72,2),[50,20]);
 assert.deepEqual(allocateCellArea(requests,22,2),[10,10]);
});
test('GTK integer natural distribution tie and expand remainders use packing order',()=>{
 assert.deepEqual(allocateCellArea([r(10,20),r(10,20),r(10,20)],35,1),[11,11,11]);
 assert.deepEqual(allocateCellArea([r(10,20),r(10,20),r(10,20)],34,1),[11,11,10]);
 assert.deepEqual(allocateCellArea([r(10,10,true),r(10,10,true),r(10,10,true)],36,1),[12,11,11]);
});
test('conditional fixed groups retain cached request but do not paint invisible cells',()=>{
 const requests=[r(12,12,false,false),r(26,26,false,false),r(24,80,true,false),r(36,70)];
 assert.deepEqual(allocateCellArea(requests,170,2),[0,0,0,70]);
 assert.deepEqual(allocateCellArea([r(12,12),r(26,26),r(24,80,true),r(36,70,false,false)],170,2),[12,26,128,0]);
});
test('space below minima preserves requests for subsequent cell-area clipping',()=>{
 assert.deepEqual(allocateCellArea([r(20,40),r(15,25,true)],18,2),[20,15]);
 assert.deepEqual(allocateCellArea([r(0,0),r(10,20)],5,2),[0,10]);
});
