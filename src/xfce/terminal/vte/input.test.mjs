import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Terminal} from '../../../../.parity/ring-oracle/js/vte.js';
import {TerminalKeyboard} from '../../../../.parity/ring-oracle/js/keyboard.js';
import {TerminalPty} from '../../../../.parity/ring-oracle/js/pty.js';
import {pastify} from '../../../../.parity/ring-oracle/js/pastify.js';
import {Pty,SIG,E} from '/home/dev/src/vibeos/.parity/ref-aefc3ef/native/session/kernel-tty.mjs';
const enc=new TextEncoder(),dec=new TextDecoder(),tick=()=>new Promise(resolve=>setImmediate(resolve));
const size={rows:24,columns:80,pixelWidth:640,pixelHeight:384};
function clipboard(){
	const writes=[];
	return {writes,readText:async()=> 'one\r\ntwo\n\x03\x1b',writeText:async(sel,text)=>{writes.push([sel,text]);}};
}
test('Ctrl+C sends exactly one VINTR through the real kernel line discipline; Ctrl+Shift+C copies',async()=>{
	const signals=[],kernel={killpg:(pg,sig)=>signals.push([pg,sig])},real=new Pty(kernel,1,10,11);
	real.fg=73;
	const clip=clipboard();
	const service={spawn:async()=>({pid:73,write:async(bytes)=>real.write(real.m,bytes,true).value,resize:async()=>{},close:async()=>{}})};
	const pty=new TerminalPty(service,{data(){},exit(){},end(){}});
	const t=new Terminal(80,24,1000,{send:bytes=>pty.write(bytes)}),keyboard=new TerminalKeyboard(t,{clipboard:clip});
	await pty.open(['/bin/sh'],size);
	t.feed(enc.encode('selected output'));
	t.selection.selectAll();
	const selected=t.selection.getSelectedText();
	assert.equal(keyboard.keyPress({key:'c',code:'KeyC',ctrlKey:true}),true);
	await tick();
	assert.equal(real.transcript.inputBytes,1);
	assert.deepEqual([...real.transcript.input[0]],[3]);
	assert.deepEqual(signals,[[73,SIG.INT]]);
	assert.equal(dec.decode(real.out.take(20)),'^C');
	assert.equal(keyboard.keyPress({key:'C',code:'KeyC',ctrlKey:true,shiftKey:true}),true);
	await tick();
	assert.deepEqual(clip.writes,[['clipboard',selected]]);
	assert.equal(real.transcript.inputBytes,1);
	assert.deepEqual(signals,[[73,SIG.INT]]);
	await pty.close();
});
test('raw mode Ctrl+C is one byte and does not fabricate SIGINT',async()=>{
	const signals=[],real=new Pty({killpg:(...args)=>signals.push(args)},2,12,13);
	real.fg=77;real.termios.lflag&=~(1|2|8);
	const t=new Terminal(80,24,1000,{send:bytes=>real.write(real.m,bytes,true)});
	const k=new TerminalKeyboard(t,{clipboard:clipboard()});
	k.keyPress({key:'c',code:'KeyC',ctrlKey:true});
	assert.equal(real.transcript.inputBytes,1);assert.deepEqual([...real.raw.take(10)],[3]);assert.deepEqual(signals,[]);
});
test('normal keys, bracketed paste with control pictures, focus reporting, erase bindings',async()=>{
	const sent=[],t=new Terminal(80,24,1000,{send:b=>sent.push(dec.decode(b))});
	const k=new TerminalKeyboard(t,{clipboard:clipboard(),ttyErase:()=>127});
	k.keyPress({key:'ArrowUp'});t.feed(enc.encode('\x1b[?1h'));k.keyPress({key:'ArrowUp',ctrlKey:true});
	k.keyPress({key:'Backspace'});k.keyPress({key:'Backspace',ctrlKey:true});
	k.keyPress({key:'Delete',altKey:true});
	k.keyPress({key:'é'});k.keyPress({key:'c',ctrlKey:true,altKey:true});
	t.feed(enc.encode('\x1b[?2004h\x1b[?1004h'));k.focus(true);k.focus(true);k.focus(false);
	k.keyPress({key:'V',shiftKey:true,ctrlKey:true});await tick();
	assert.deepEqual(sent,['\x1b[A','\x1b[1;5A','\x7f','\x08','\x1b[3;3~','é','\x1b\x03','\x1b[O','\x1b[I','\x1b[O','\x1b[200~one\rtwo\r\u2403\u241b\x1b[201~']);
	assert.equal(pastify('a\0\t\u009b\x7f',false),'a\0\t\ufffd\u2421');
});
test('queued PTY writes preserve order through partial writes, EAGAIN, and onWritable',async()=>{
	let h,attempt=0,closed=0;const actual=[],resizes=[],events=[];
	const service={spawn:async(argv,opts,handlers)=>{
		h=handlers;assert.deepEqual(argv,['sh']);assert.deepEqual(opts,size);
		return {pid:99,write:async b=>{attempt++;if(attempt===1)throw Object.assign(Error("again"),{errno:E.EAGAIN});if(attempt===2){actual.push(b[0]);queueMicrotask(()=>h.onWritable());return 1;}actual.push(...b);return b.length;},resize:async(...args)=>resizes.push(args),close:async()=>{closed++;}};
	}};
	const pty=new TerminalPty(service,{data:b=>events.push([...b]),exit:s=>events.push(s),end:()=>events.push('end')});
	pty.write(Uint8Array.of(1,2,3));await pty.open(['sh'],size);await tick();assert.deepEqual(actual,[]);
	pty.write(Uint8Array.of(4));h.onWritable();await tick();assert.deepEqual(actual,[1,2,3,4]);
	pty.resize({...size,rows:30});await tick();assert.deepEqual(resizes,[[30,80,640,384]]);
	h.onData(Uint8Array.of(5));h.onExit(42);h.onEnd();assert.deepEqual(events,[[5],42,'end']);
	await pty.close();await pty.close();assert.equal(closed,1);
});
