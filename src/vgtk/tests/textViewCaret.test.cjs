const test=require('node:test');
const assert=require('node:assert/strict');
const {textViewCursorStem,textViewBlinkDelay}=require('../../../.parity/vgtk-tests/widgets/textViewCaret.js');
test('GTK insertion stem rounds raw Pango units, not DOM line height',()=>{
 assert.deepEqual(textViewCursorStem({x:2048,y:1024,width:0,height:17408},0.04,false),{x:2,y:1,width:1,height:17});
 assert.deepEqual(textViewCursorStem({x:2048,y:1024,width:0,height:17408},0.04,true),{x:1,y:1,width:1,height:17});
 assert.deepEqual(textViewCursorStem({x:1536,y:-512,width:0,height:51200},0.04,false),{x:1,y:0,width:3,height:50});
});
test('TextView blink initial, pending, hidden and visible phases follow GTK ratios',()=>{
 assert.deepEqual(['initial','pending','hidden','visible'].map(p=>textViewBlinkDelay(1200,p)),[400,1200,400,800]);
 assert.equal(textViewBlinkDelay(1000,'visible'),666);
});
