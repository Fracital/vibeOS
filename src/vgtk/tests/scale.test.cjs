const {test}=require('node:test');
const assert=require('node:assert/strict');
const {scaleRangeAllocation}=require('../../../.parity/vgtk-tests/widgets/scale.js');
test('GTK range allocation reserves value border and centers cross-axis gadget',()=>{
 const min={width:4,height:4},value={width:37,height:17};
 assert.deepEqual(scaleRangeAllocation({width:315,height:10},min,value,'right',false),{x:0,y:3,width:278,height:4});
 assert.deepEqual(scaleRangeAllocation({width:315,height:10},min,value,'left',false),{x:37,y:3,width:278,height:4});
 assert.deepEqual(scaleRangeAllocation({width:315,height:31},min,value,'top',false),{x:0,y:22,width:315,height:4});
 assert.deepEqual(scaleRangeAllocation({width:10,height:315},min,value,'bottom',true),{x:3,y:0,width:4,height:298});
 assert.deepEqual(scaleRangeAllocation({width:2,height:3},min,value,'right',false),{x:0,y:0,width:2,height:3});
});
