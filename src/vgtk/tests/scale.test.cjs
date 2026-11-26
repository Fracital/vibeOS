const {test}=require('node:test');
const assert=require('node:assert/strict');
const {scaleRangeAllocation,scaleCoordValue,scaleTroughAction,scaleAutoscrollIncrement,scaleEdgeAutoscroll,scaleFineTuneFactor}=require('../../../.parity/vgtk-tests/widgets/scale.js');
test('GTK range allocation reserves value border and centers cross-axis gadget',()=>{
 const min={width:4,height:4},value={width:37,height:17};
 assert.deepEqual(scaleRangeAllocation({width:315,height:10},min,value,'right',false),{x:0,y:3,width:278,height:4});
 assert.deepEqual(scaleRangeAllocation({width:315,height:10},min,value,'left',false),{x:37,y:3,width:278,height:4});
 assert.deepEqual(scaleRangeAllocation({width:315,height:31},min,value,'top',false),{x:0,y:22,width:315,height:4});
 assert.deepEqual(scaleRangeAllocation({width:10,height:315},min,value,'bottom',true),{x:3,y:0,width:4,height:298});
 assert.deepEqual(scaleRangeAllocation({width:2,height:3},min,value,'right',false),{x:0,y:0,width:2,height:3});
});

test('GTK scale trough mapping and primary warp preference',()=>{
 assert.equal(scaleCoordValue(250,100,302,2,0,1),.5);
 assert.equal(scaleCoordValue(250,100,302,2,0,1,true),.5);
 assert.equal(scaleCoordValue(99,100,302,2,0,1),0);
 assert.equal(scaleTroughAction(0,false,true),'warp');
 assert.equal(scaleTroughAction(0,true,true),'page');
 assert.equal(scaleTroughAction(1,false,true),'page');
 assert.equal(scaleTroughAction(0,false,false),'page');
 assert.equal(scaleTroughAction(0,true,false),'warp');
 assert.equal(scaleTroughAction(1,false,false),'warp');
 assert.equal(scaleTroughAction(0,false,false,true),'warp');
});

test('GtkRange frame autoscroll uses step and perpendicular acceleration',()=>{
 assert.equal(scaleAutoscrollIncrement(1,10,'end',0),.05);
 assert.equal(scaleAutoscrollIncrement(1,10,'start',20),-.05);
 assert.equal(scaleAutoscrollIncrement(1,10,'end',120),.5);
 assert.equal(scaleAutoscrollIncrement(1,10,'start',-220),-.95);
 assert.equal(scaleAutoscrollIncrement(1,10,'end',900),.95);
 assert.equal(scaleAutoscrollIncrement(1,10,'step-forward',220),.05);
 assert.equal(scaleAutoscrollIncrement(1,10,'page-backward',220),-.5);
});

test('fine-tune edge scrolling uses strict GTK allocation edge thresholds and inversion',()=>{
 assert.equal(scaleEdgeAutoscroll(14,100,false),'step-backward');
 assert.equal(scaleEdgeAutoscroll(15,100,false),undefined);
 assert.equal(scaleEdgeAutoscroll(85,100,false),undefined);
 assert.equal(scaleEdgeAutoscroll(86,100,false),'step-forward');
 assert.equal(scaleEdgeAutoscroll(0,100,true),'step-forward');
 assert.equal(scaleEdgeAutoscroll(100,100,true),'step-backward');
 assert.equal(scaleFineTuneFactor(300,100),.25);
 assert.equal(scaleFineTuneFactor(100,1000),.1);
});
