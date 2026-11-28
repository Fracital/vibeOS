const {test}=require('node:test');
const assert=require('node:assert/strict');
const {captureShortcut}=require('../../../.parity/vgtk-tests/widgets/inputGrab.js');

// libxfce4ui 4.21.9 xfce-shortcut-dialog.c: every key-press replaces the
// shortcut and its keycaps, every key-release emits validate-shortcut with
// the stored shortcut, Escape and bare modifiers are shortcuts too.
function harness(options={}){
	const view=new EventTarget();
	const document={activeElement:null,defaultView:view};
	const widget={element:{ownerDocument:document},connect:()=>1,disconnect(){},grabFocus(){}};
	const log=[];
	let grabbed=0;
	const host={grabKeyboard(){grabbed++;return ()=>{grabbed--;};}};
	const release=captureShortcut(widget,host,{
		accept:shortcut=>log.push(['accept',shortcut]),
		cancel:()=>log.push(['cancel']),
		preview:(shortcut,label,keycaps)=>log.push(shortcut===undefined?['prompt']:['preview',shortcut,label,keycaps]),
		...options.validate?{validate:shortcut=>{log.push(['validate',shortcut]);return options.validate(shortcut);}}:{},
	});
	const send=(type,key,extra={})=>{
		const event=new Event(type,{cancelable:true});
		Object.assign(event,{key,ctrlKey:false,altKey:false,shiftKey:false,metaKey:false,...extra});
		view.dispatchEvent(event);
		return event;
	};
	return {log,send,release,grabbed:()=>grabbed,settle:()=>new Promise(resolve=>setImmediate(resolve))};
}

test('Ctrl+A: modifier press, key press, release validates and accepts',async()=>{
	const h=harness({validate:()=>true});
	const down=h.send('keydown','Control',{ctrlKey:true});
	assert.equal(down.defaultPrevented,true);
	h.send('keydown','a',{ctrlKey:true});
	h.send('keyup','a',{ctrlKey:true});
	await h.settle();
	assert.deepEqual(h.log,[
		['preview','<Primary>Control_L','Ctrl+Control L',['Ctrl','Control L']],
		['preview','<Primary>a','Ctrl+A',['Ctrl','A']],
		['validate','<Primary>a'],
		['accept','<Primary>a'],
	]);
	assert.equal(h.grabbed(),0);
});

test('Escape is captured, a rejected shortcut is validated again on the next release',async()=>{
	let answer=false;
	const h=harness({validate:()=>answer});
	h.send('keydown','Escape');h.send('keyup','Escape');await h.settle();
	h.send('keydown','Control',{ctrlKey:true});
	h.send('keydown','Enter',{ctrlKey:true});
	h.send('keyup','Enter',{ctrlKey:true});await h.settle();
	answer=true;
	h.send('keyup','Control');await h.settle();
	assert.deepEqual(h.log,[
		['preview','Escape','Escape',['Escape']],
		['validate','Escape'],
		['prompt'],
		['preview','<Primary>Control_L','Ctrl+Control L',['Ctrl','Control L']],
		['preview','<Primary>Return','Ctrl+Return',['Ctrl','Return']],
		['validate','<Primary>Return'],
		['prompt'],
		['validate','<Primary>Return'],
		['accept','<Primary>Return'],
	]);
});

test('a bare modifier press and release is a shortcut',async()=>{
	const h=harness({validate:()=>true});
	h.send('keydown','Alt',{altKey:true});h.send('keyup','Alt');await h.settle();
	assert.deepEqual(h.log.at(-1),['accept','<Alt>Alt_L']);
});

test('releases of keys pressed before the capture, and keys Broadway drops, do nothing',async()=>{
	const h=harness({validate:()=>true});
	h.send('keyup','Enter');
	h.send('keydown','Meta',{metaKey:true});h.send('keyup','Meta');
	await h.settle();
	assert.deepEqual(h.log,[]);
	h.release();
	assert.equal(h.grabbed(),0);
});

test('keys during an asynchronous validation are swallowed and ignored',async()=>{
	let resolve;
	const h=harness({validate:()=>new Promise(r=>{resolve=r;})});
	h.send('keydown','b',{altKey:true});h.send('keyup','b',{altKey:true});await h.settle();
	const ignored=h.send('keydown','c');
	assert.equal(ignored.defaultPrevented,true);
	h.send('keyup','c');
	resolve(true);await h.settle();
	assert.deepEqual(h.log,[['preview','<Alt>b','Alt+B',['Alt','B']],['validate','<Alt>b'],['accept','<Alt>b']]);
});

test('without a validate handler the first release accepts',async()=>{
	const h=harness();
	h.send('keydown','F5');h.send('keyup','F5');await h.settle();
	assert.deepEqual(h.log,[['preview','F5','F5',['F5']],['accept','F5']]);
});
