const assert=require('node:assert/strict');
const {test}=require('node:test');
const {desktopParentAllocation}=require('../../../.parity/vgtk-tests/platform/transientPlacement.js');
const {initialClientPosition}=require('../../../.parity/vgtk-tests/widgets/windowPosition.js');
const rect=(x,y,width,height,isConnected=true)=>({isConnected,getBoundingClientRect:()=>({x,y,width,height})});
const monitor={id:'monitor',x:0,y:0,width:1280,height:800,workarea:{x:0,y:27,width:1280,height:724},scale:1,primary:true};
test('desktop transient centers on full monitor, not workarea or hidden controller root',()=>{
 const parent=desktopParentAllocation(rect(0,0,0,0),new Map([['monitor',rect(0,0,1280,800)]]),[monitor],'monitor');
 assert.deepEqual(parent,{x:0,y:0,width:1280,height:800});
 assert.deepEqual(initialClientPosition('center-on-parent',300,140,[monitor],'monitor',parent),{x:490,y:330});
 // 140 outer including 30px titlebar -> the WM translates the 110px client.
 assert.deepEqual(initialClientPosition('center-on-parent',300,110,[monitor],'monitor',parent),{x:490,y:345});
});
test('mapped root rect is preferred; unmounted or absent desktop is not invented',()=>{
 assert.deepEqual(desktopParentAllocation(rect(10,20,600,400),undefined,[monitor]),{x:10,y:20,width:600,height:400});
 assert.equal(desktopParentAllocation(rect(0,0,0,0),undefined,[monitor]),undefined);
 assert.equal(desktopParentAllocation(rect(0,0,0,0),new Map([['monitor',rect(0,0,1280,800,false)]]),[monitor]),undefined);
});
