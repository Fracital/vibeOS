const {test}=require('node:test');const assert=require('node:assert/strict');
const {initialClientPosition}=require('../../../.parity/vgtk-tests/widgets/windowPosition.js');
const screen={id:'m',x:0,y:0,width:1280,height:800,workarea:{x:0,y:26,width:1280,height:748},scale:1,primary:true};
test('first-map GTK position trace: expanded unpositioned, collapsed centered, mapped parent relative',()=>{
 assert.equal(initialClientPosition('none',580,422,[screen],'m'),undefined);
 assert.deepEqual(initialClientPosition('center',580,100,[screen],'m'),{x:350,y:350});
 assert.deepEqual(initialClientPosition('center-on-parent',288,124,[screen],'m',{x:160,y:115,width:640,height:480}),{x:336,y:293});
 assert.equal(initialClientPosition('center-on-parent',288,124,[screen],'m'),undefined);
});
test('GTK position integer truncation, oversize and parent monitor clamping',()=>{
 assert.deepEqual(initialClientPosition('center',581,101,[screen],'m'),{x:349,y:349});
 assert.deepEqual(initialClientPosition('center',1400,900,[screen],'m'),{x:0,y:0});
 assert.deepEqual(initialClientPosition('center-on-parent',400,400,[screen],'m',{x:1240,y:740,width:60,height:60}),{x:880,y:400});
 assert.deepEqual(initialClientPosition('center-on-parent',1401,901,[screen],'m',{x:160,y:115,width:640,height:480}),{x:-60,y:-50});
});

test('GTK dialog default centers against mapped desktop parent allocation in client coordinates',()=>{
 assert.deepEqual(initialClientPosition('center-on-parent',300,140,[screen],'m',{x:0,y:0,width:1280,height:800}),{x:490,y:330});
});
