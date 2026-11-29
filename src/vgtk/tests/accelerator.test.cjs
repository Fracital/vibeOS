const {test}=require('node:test');
const assert=require('node:assert/strict');
const grab=require('../../../.parity/vgtk-tests/widgets/gtkAccelerator.js');
const {shortcutDialogKeyPressed}=require('../../../.parity/vgtk-tests/widgets/inputGrab.js');
const {acceleratorName,acceleratorParse,acceleratorGetLabel,gtkAcceleratorName,gtkAcceleratorGetLabel,gtkAcceleratorParse,gtkAcceleratorValid,broadwayKeyPress,acceleratorKeycaps}=grab;
const key=(key,extra={})=>({key,ctrlKey:false,altKey:false,shiftKey:false,metaKey:false,...extra});

// Expected values: GTK 3.24.53 gtkaccelgroup.c, gtkaccellabel.c and the
// keyvals broadway.js sends (keydown special table, Ctrl/Alt keyCode path,
// keypress character path); cross-checked against a host GTK 3.24.49 oracle.
test('accelerator names of Broadway key presses',()=>{
	assert.equal(acceleratorName(key('F4',{altKey:true})),'<Alt>F4');
	assert.equal(acceleratorName(key('A',{ctrlKey:true,shiftKey:true})),'<Primary><Shift>a');
	assert.equal(acceleratorName(key('a',{ctrlKey:true})),'<Primary>a');
	assert.equal(acceleratorName(key('Delete',{ctrlKey:true,altKey:true})),'<Primary><Alt>Delete');
	// Broadway never reports Super
	assert.equal(acceleratorName(key('ArrowLeft',{metaKey:true})),'Left');
	assert.equal(acceleratorName(key(' ')),'space');
	assert.equal(acceleratorName(key('Enter')),'Return');
	assert.equal(acceleratorName(key('Escape')),'Escape');
	assert.equal(acceleratorName(key('Tab',{shiftKey:true})),'<Shift>Tab');
	// a modifier's own keydown carries its mask
	assert.equal(acceleratorName(key('Shift',{shiftKey:true})),'<Shift>Shift_L');
	assert.equal(acceleratorName(key('Shift',{code:'ShiftRight',shiftKey:true})),'<Shift>Shift_L');
	assert.equal(acceleratorName(key('Control',{ctrlKey:true})),'<Primary>Control_L');
	assert.equal(acceleratorName(key('Alt',{altKey:true})),'<Alt>Alt_L');
	assert.equal(acceleratorName(key('Meta',{metaKey:true})),undefined);
	assert.equal(acceleratorName(key('a',{isComposing:true})),undefined);
	assert.equal(acceleratorName(key('a',{keyCode:229})),undefined);
	// shifted characters: keypress path and the Ctrl/Alt remap table
	assert.equal(acceleratorName(key('!',{code:'Digit1',shiftKey:true})),'<Shift>exclam');
	assert.equal(acceleratorName(key('!',{code:'Digit1',shiftKey:true,ctrlKey:true})),'<Primary><Shift>exclam');
	assert.equal(acceleratorName(key('-',{code:'Minus',ctrlKey:true})),'<Primary>minus');
	assert.equal(acceleratorName(key('-',{code:'Minus',ctrlKey:true,keyCode:173})),'<Primary>hyphen');
	// no keypad keyvals: broadway.js tests the absent keyLocation
	assert.equal(acceleratorName(key('1',{code:'Numpad1'})),'1');
	assert.equal(acceleratorName(key('1',{code:'Numpad1',ctrlKey:true})),'<Primary>a');
	assert.equal(acceleratorName(key('+',{code:'NumpadAdd',ctrlKey:true})),'<Primary>k');
	assert.equal(acceleratorName(key('End',{code:'Numpad1'})),'End');
	assert.equal(acceleratorName(key('Enter',{code:'NumpadEnter'})),'Return');
	assert.equal(acceleratorName(key('PrintScreen',{altKey:true})),'<Alt>comma');
	// Latin 1 directly, the rest through broadway.js unicodeTable
	assert.equal(acceleratorName(key('é')),'eacute');
	assert.equal(acceleratorName(key('ł')),'lstroke');
	assert.equal(acceleratorName(key('Ж',{shiftKey:true})),'<Shift>Cyrillic_zhe');
	assert.deepEqual(broadwayKeyPress(key('F1',{shiftKey:true})),{keyval:0xffbe,state:1});
});

test('gtk_accelerator_name modifier order and names',()=>{
	assert.equal(gtkAcceleratorName(0x61,5),'<Primary><Shift>a');
	assert.equal(gtkAcceleratorName(0x41,4|0x4000000),'<Primary><Super>a');
	assert.equal(gtkAcceleratorName(0x7a,0x40000009),'<Release><Shift><Alt>z');
	assert.equal(gtkAcceleratorName(0x62,0xf0|0x18000000),'<Mod2><Mod3><Mod4><Mod5><Meta><Hyper>b');
	assert.equal(gtkAcceleratorName(0x1008ff12,0),'AudioMute');
	assert.equal(gtkAcceleratorName(0xff56,0),'Page_Down');
	assert.equal(gtkAcceleratorName(0x1000142,0),'lstroke');
	assert.equal(gtkAcceleratorName(0x101f600,0),'U+1F600');
	assert.equal(gtkAcceleratorName(0x1001f600,0),'0x1001f600');
	assert.equal(gtkAcceleratorName(0x14,0),'0x14');
	assert.equal(gtkAcceleratorName(0,8),'<Alt>');
	assert.equal(gtkAcceleratorName(0xffffff,0),'0xffffff');
});

test('gtk_accelerator_parse',()=>{
	assert.deepEqual(gtkAcceleratorParse('<Primary><Shift>a'),{key:0x61,mods:5});
	assert.deepEqual(gtkAcceleratorParse('<ctl>F1'),{key:0xffbe,mods:4});
	assert.deepEqual(gtkAcceleratorParse('<shft><ALT>Delete'),{key:0xffff,mods:9});
	assert.deepEqual(gtkAcceleratorParse('<Mod4>b'),{key:0x62,mods:0x40});
	assert.deepEqual(gtkAcceleratorParse('<Super>KP_Left'),{key:0xff96,mods:0x4000000});
	assert.deepEqual(gtkAcceleratorParse('<Release>A'),{key:0x61,mods:0x40000000});
	assert.deepEqual(gtkAcceleratorParse('XF86AudioMute'),{key:0x1008ff12,mods:0});
	assert.deepEqual(gtkAcceleratorParse('Next'),{key:0xff56,mods:0});
	assert.deepEqual(gtkAcceleratorParse('<Alt>'),{key:0,mods:8});
	// an unknown modifier, a keycode and an unknown name are errors
	assert.deepEqual(gtkAcceleratorParse('<Foo>a'),{key:0,mods:0});
	assert.deepEqual(gtkAcceleratorParse('<Control>0x41'),{key:0,mods:0});
	assert.deepEqual(gtkAcceleratorParse('<Alt>nosuch'),{key:0,mods:0});
	assert.deepEqual(acceleratorParse('<Primary>q'),{keyval:'q',code:0x71,mods:4});
	assert.deepEqual(acceleratorParse('<Shift>A'),{keyval:'a',code:0x61,mods:1});
	assert.equal(acceleratorParse('nosuch'),undefined);
	assert.equal(gtkAcceleratorValid(0xffe1,0),false);
	assert.equal(gtkAcceleratorValid(0xff51,0),false);
	assert.equal(gtkAcceleratorValid(0xff51,4),true);
	assert.equal(gtkAcceleratorValid(0x1f,4),false);
});

test('gtk_accelerator_get_label text and keycaps',()=>{
	assert.equal(gtkAcceleratorGetLabel(0x61,4),'Ctrl+A');
	assert.equal(gtkAcceleratorGetLabel(0xffc1,8),'Alt+F4');
	assert.equal(gtkAcceleratorGetLabel(0x20,5),'Shift+Ctrl+Space');
	assert.equal(gtkAcceleratorGetLabel(0x5c,0),'Backslash');
	assert.equal(gtkAcceleratorGetLabel(0xffb1,4),'Ctrl+KP 1');
	assert.equal(gtkAcceleratorGetLabel(0xffaa,0),'KP *');
	assert.equal(gtkAcceleratorGetLabel(0xffbd,0),'=');
	assert.equal(gtkAcceleratorGetLabel(0xffe1,1),'Shift+Shift L');
	assert.equal(gtkAcceleratorGetLabel(0xff56,0),'Page Down');
	assert.equal(gtkAcceleratorGetLabel(0x1008ff12,0),'AudioMute');
	assert.equal(gtkAcceleratorGetLabel(0xfe03,0),'Level3 Shift');
	assert.equal(gtkAcceleratorGetLabel(0x4000000|0x61,0),'0x4000061');
	assert.equal(gtkAcceleratorGetLabel(0x61,0x4000000|0x10000000|0x8000000),'Super+Hyper+Meta+A');
	assert.equal(gtkAcceleratorGetLabel(0xdf,0),'ß');
	assert.equal(gtkAcceleratorGetLabel(0x10024d0,0),'ⓐ');
	assert.equal(gtkAcceleratorGetLabel(0x1001f80,0),'ᾈ');
	assert.equal(gtkAcceleratorGetLabel(0,4),'Ctrl');
	assert.equal(gtkAcceleratorGetLabel(0,0),'');
	assert.equal(acceleratorGetLabel('<Primary>plus'),'Ctrl++');
	assert.deepEqual(acceleratorKeycaps('Ctrl++'),['Ctrl','','']);
	assert.deepEqual(acceleratorKeycaps(''),[]);
	assert.deepEqual(shortcutDialogKeyPressed({keyval:0xffe1,state:1}),{shortcut:'<Shift>Shift_L',label:'Shift+Shift L',keycaps:['Shift','Shift L']});
	// Alt+Sys_Req is recorded as Alt+Print
	assert.equal(shortcutDialogKeyPressed({keyval:0xff15,state:8}).shortcut,'<Alt>Print');
	// button state bits are outside the default mod mask
	assert.equal(shortcutDialogKeyPressed({keyval:0x61,state:0x104}).shortcut,'<Primary>a');
});

const {acceleratorLabel}=require('../../../.parity/vgtk-tests/widgets/accelLabel.js');
test('manual GtkAccelLabel display keyvals',()=>{
 assert.equal(acceleratorLabel(0x63,4),'Ctrl+C');
 assert.equal(acceleratorLabel(0xffc1,8),'Alt+F4');
 assert.equal(acceleratorLabel(0x20,5),'Shift+Ctrl+Space');
 assert.equal(acceleratorLabel(0,4),'');
 assert.equal(acceleratorLabel(0xffb1,4),'Ctrl+KP 1');
});
