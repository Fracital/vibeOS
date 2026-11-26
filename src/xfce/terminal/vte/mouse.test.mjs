import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Terminal} from '../../../../.parity/ring-oracle/js/vte.js';
import {TerminalMouse} from '../../../../.parity/ring-oracle/js/mouse.js';
import {SHIFT,ALT,CONTROL} from '../../../../.parity/ring-oracle/js/keymap.js';
const enc=new TextEncoder(),dec=new TextDecoder();
const fixture=()=>{
	const sent=[],read=[],copy=[],paste=[],menus=[];
	const t=new Terminal(80,24,1000,{send:b=>sent.push(b)});
	const m=new TerminalMouse(t,{geometry:()=>({cellWidth:8,cellHeight:16,usableHeight:384}),focus:()=>t.focused=true,
		selectionReading:enabled=>read.push(enabled),copyPrimary:s=>copy.push(s),pastePrimary:()=>paste.push(true),contextMenu:p=>{menus.push(p);return true;}});
	return {t,m,sent,read,copy,paste,menus,text:()=>sent.map(b=>dec.decode(b))};
};
const point=(x,y,modifiers=0)=>({x,y,modifiers});
test('SGR mouse press, move, release and smooth scroll; shift overrides tracking',()=>{
	const {t,m,text,read}=fixture();
	t.feed(enc.encode('\x1b[?1002h\x1b[?1006h'));
	assert.equal(m.press({...point(16,16,CONTROL|ALT),button:1,count:1}),true);
	assert.equal(m.motion(point(16,16,CONTROL|ALT)),false);
	assert.equal(m.motion(point(24,16,CONTROL|ALT)),true);
	assert.equal(m.release({...point(24,16,CONTROL|ALT),button:1}),true);
	m.scroll(-.4,point(24,16));m.scroll(-.6,point(24,16));
	assert.deepEqual(text(),['\x1b[<24;3;2M','\x1b[<56;4;2M','\x1b[<24;4;2m','\x1b[<64;4;2M']);
	t.feed(enc.encode('abc def'));
	m.press({...point(0,0,SHIFT),button:1,count:1});m.motion(point(24,0,SHIFT));m.release({...point(24,0,SHIFT),button:1});
	assert.deepEqual(read,[false,true]);assert.equal(t.selection.getSelectedText(),'abc');
	m.dispose();
});
test('X10 and legacy mouse use binary bytes, not UTF8 encoding',()=>{
	const {t,m,sent}=fixture();t.feed(enc.encode('\x1b[?9h'));
	m.press({...point(632,368,CONTROL),button:1,count:1});
	m.release({...point(632,368,CONTROL),button:1});
	assert.deepEqual(sent.map(b=>[...b]),[[27,91,77,32,112,56]]);
	t.feed(enc.encode('\x1b[?1000h'));
	m.press({...point(0,0,SHIFT|CONTROL),button:3,count:1});
	m.release({...point(0,0,SHIFT|CONTROL),button:3});
	assert.deepEqual(sent.slice(1).map(b=>[...b]),[[27,91,77,54,33,33],[27,91,77,55,33,33]]);
	m.dispose();
});
test('selection drag threshold and word selection; primary copy/paste; context menu',()=>{
	const {t,m,read,copy,paste,menus}=fixture();t.feed(enc.encode('hello world'));
	m.press({...point(0,0),button:1,count:1});m.motion(point(3,0));assert.deepEqual(read,[]);
	m.motion(point(40,0));m.release({...point(40,0),button:1});assert.deepEqual(copy,['hello']);assert.deepEqual(read,[false,true]);
	m.press({...point(56,0),button:1,count:1});m.press({...point(56,0),button:1,count:2});
	m.release({...point(56,0),button:1});assert.equal(copy.at(-1),'world');
	m.press({...point(4,4),button:2,count:1});assert.deepEqual(paste,[true]);
	m.press({...point(4,4),button:3,count:1});assert.equal(menus.length,0); // middle still down
	m.release({...point(4,4),button:2});m.press({...point(4,4),button:3,count:1});assert.equal(menus.length,1);
	m.dispose();
});
test('normal scrollback and alternate screen arrow scrolling',()=>{
	const {t,m,text}=fixture();t.feed(enc.encode('line\r\n'.repeat(60)));const bottom=t.screen.insertDelta;
	m.scroll(-1,point(0,0));assert.equal(t.screen.scrollDelta,bottom-3);
	t.feed(enc.encode('\x1b[?1049h\x1b[?1007h\x1b[?1h'));
	m.scroll(-1,point(0,0));assert.deepEqual(text(),['\x1bOA','\x1bOA','\x1bOA']);
	m.dispose();
});
