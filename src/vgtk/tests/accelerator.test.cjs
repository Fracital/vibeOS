const {test}=require('node:test');
const assert=require('node:assert/strict');
const {acceleratorName}=require('../../../.parity/vgtk-tests/widgets/inputGrab.js');
const key=(key,extra={})=>({key,ctrlKey:false,altKey:false,shiftKey:false,metaKey:false,...extra});
test('GTK key names and modifiers, no pure modifier or IME commit',()=>{
	assert.equal(acceleratorName(key('F4',{altKey:true})),'<Alt>F4');
	assert.equal(acceleratorName(key('A',{ctrlKey:true,shiftKey:true})),'<Shift><Control>a');
	assert.equal(acceleratorName(key('ArrowLeft',{metaKey:true})),'<Super>Left');
	assert.equal(acceleratorName(key(' ')),'space');
	assert.equal(acceleratorName(key('Shift')),undefined);
	assert.equal(acceleratorName(key('a',{isComposing:true})),undefined);
});
