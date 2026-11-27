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

const {acceleratorLabel}=require('../../../.parity/vgtk-tests/widgets/accelLabel.js');
test('manual GtkAccelLabel display keyvals',()=>{
 assert.equal(acceleratorLabel(0x63,4),'Ctrl+C');
 assert.equal(acceleratorLabel(0xffc1,8),'Alt+F4');
 assert.equal(acceleratorLabel(0x20,5),'Shift+Ctrl+Space');
 assert.equal(acceleratorLabel(0,4),'');
 assert.equal(acceleratorLabel(0xffb1,4),'Ctrl+KP 1');
});
