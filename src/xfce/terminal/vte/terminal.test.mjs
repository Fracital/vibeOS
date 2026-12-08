// Screen-state tests; these are not the real-session pixel parity gate.
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Terminal } from '../../../../.parity/ring-oracle/js/vte.js';
import { appendToString } from '../../../../.parity/ring-oracle/js/vteunistr.js';
import { TerminalPainter } from '../../../../.parity/ring-oracle/js/paint.js';
import { DrawingMetrics } from '../../../../.parity/ring-oracle/js/drawing-cairo.js';
const enc=new TextEncoder(),dec=new TextDecoder();
const feed=(t,s)=>t.feed(enc.encode(s));
function text(t,row){
	const r=t.screen.rowData.index(t.screen.insertDelta+row);
	if(!r)return '';
	let s='';
	for(let i=0;i<r.len;i++)if(!r.cells[i].attr.fragment())s+=r.cells[i].c?appendToString(r.cells[i].c):' ';
	return s;
}
test('graphic insertion, pending wrap, DEC charset, combining and wide fragments',()=>{
	const t=new Terminal(8,3);
	feed(t,'abcdefgh');assert.equal(t.screen.cursor.col,8);assert.equal(t.getXtermCursorColumn(),7);
	feed(t,'\x1b[K');assert.equal(t.screen.cursor.col,8);
	feed(t,'i');assert.equal(text(t,0),'abcdefgh');assert.equal(t.screen.rowData.index(0).attr.softWrapped,true);
	feed(t,'\r\n\x1b(0lqk\x1b(B中\u0301');
	assert.equal(text(t,2),'┌─┐中́');
	const r=t.screen.rowData.index(2);
	assert.equal(r.cells[3].attr.columns(),2);assert.equal(r.cells[4].attr.fragment(),true);
	feed(t,'\x1b[2;5H\x1b[6n');
});
test('cursor and horizontal margin, insert delete and erase',()=>{
	const replies=[],t=new Terminal(8,4,100,{send:b=>replies.push(dec.decode(b))});
	feed(t,'abcdefgh\x1b[1;3H\x1b[2P');
	assert.equal(text(t,0),'abefgh  ');
	feed(t,'\x1b[2@XY');assert.equal(text(t,0),'abXYefgh');
	feed(t,'\x1b[1K');assert.equal(text(t,0),'     fgh');
	feed(t,'\x1b[?69h\x1b[2;6s\x1b[2;4r\x1b[?6h\x1b[2;3H\x1b[6n\x1b[?6n');
	assert.deepEqual(replies,['\x1b[2;3R','\x1b[?2;3;1R']);
	assert.deepEqual([t.getXtermCursorRow(),t.getXtermCursorColumn()],[2,3]);
});
test('normal history, restricted scroll and alternate screen restoration',()=>{
	const t=new Terminal(8,3,50);
	feed(t,'one\r\ntwo\r\nthree\r\nfour');
	assert.equal(t.screen.insertDelta,1);assert.equal(text(t,0),'two');assert.equal(text(t,2),'four');
	feed(t,'\x1b[?1049hALT');assert.equal(t.screen,t.alternate);assert.equal(text(t,2),'    ALT');
	feed(t,'\x1b[?1049l');assert.equal(t.screen,t.normal);assert.equal(text(t,2),'four');
	assert.equal(t.getXtermCursorColumn(),4);
	feed(t,'\x1b[2;3r\x1b[3;1H\n');
	assert.equal(text(t,0),'two');assert.equal(text(t,1),'four');assert.equal(text(t,2),'');
	assert.equal(t.screen.insertDelta,1);
});
test('SGR color encodings, resets, repeat, and malformed UTF8 chunking',()=>{
	const t=new Terminal(10,3);
	feed(t,'\x1b[1;31;48;5;33mA\x1b[4:3;38:2::12:34:56mB\x1b[0mC\x1b[2b');
	const r=t.screen.rowData.index(0);
	assert.equal(r.cells[0].attr.bold(),true);assert.equal(r.cells[0].attr.fore(),513);assert.equal(r.cells[0].attr.back(),33);
	assert.equal(r.cells[1].attr.underline(),3);assert.equal(r.cells[1].attr.fore(),0x10c2238);
	assert.equal(r.cells[2].attr.fore(),256);assert.equal(text(t,0),'ABCCC');
	t.feed(Uint8Array.of(0xe2,0x82));t.feed(Uint8Array.of(0xac,0xff,65));
	assert.equal(text(t,0),'ABCCC€�A');
});
test('smart tabs and fragment cleanup',()=>{
	const t=new Terminal(16,2);
	feed(t,'a\tb');let r=t.screen.rowData.index(0);
	assert.equal(r.cells[1].c,9);assert.equal(r.cells[1].attr.columns(),7);assert.equal(r.cells[7].attr.fragment(),true);
	feed(t,'\x1b[1;5HX');r=t.screen.rowData.index(0);
	assert.equal(text(t,0),'a   X\tb');assert.equal(r.cells[5].attr.columns(),3);
});
test('mode reports, cursor style, status strings, title and hyperlink state',()=>{
	const replies=[],titles=[],t=new Terminal(10,4,50,{send:b=>replies.push(dec.decode(b)),title:s=>titles.push(s)});
	t.sequences.allowHyperlink=true;
	feed(t,'\x1b[?25$p\x1b[?25l\x1b[?25$p\x1b[5 q\x1bP$q q\x1b\\\x1b]2;one\x07\x1b[22t\x1b]2;two\x07\x1b[23t');
	assert.deepEqual(replies,['\x1b[?25;1$y','\x1b[?25;2$y','\x1bP1$r5 q\x1b\\']);
	// emit_pending_signals: one window-title-changed per processing pass, and
	// only when the title differs from the last one emitted
	assert.deepEqual(titles,['one']);
	feed(t,'\x1b]8;id=abc;https://example.com\x07x\x1b]8;;\x07y');
	assert.equal(t.screen.rowData.getHyperlinkAtPosition(0,0,false).hyperlink,'abc;https://example.com');
	assert.equal(t.screen.rowData.index(0).cells[1].attr.hyperlinkIdx,0);
	assert.equal(t.pendingCommands.size,0);
});
test('selection endpoints, soft paragraphs, word classes and tabs',()=>{
	const t=new Terminal(8,4);
	feed(t,'abcdefghij\r\nX\tY');
	const sel=t.selection;
	sel.startSelection({row:1,col:0,half:0},'word');
	assert.equal(sel.getSelectedText(),'abcdefghij');
	sel.maybeEndSelection();
	sel.startSelection({row:2,col:0,half:0},'line');
	assert.equal(sel.getSelectedText(),'X\tY\n');
	sel.maybeEndSelection();
	sel.selectAll();
	assert.equal(sel.getSelectedText(),'abcdefghij\nX\tY\n');
	feed(t,'\x1b[1;1HZ');assert.equal(sel.resolved,undefined);
});
test('selection does not split wide cells, and trailing empty cells are omitted',()=>{
	const t=new Terminal(12,4);
	feed(t,'a中b\x1b[44m\x1b[K');
	const sel=t.selection;
	sel.startSelection({row:0,col:1,half:1},'char');
	sel.modifySelection({row:0,col:2,half:0});
	assert.equal(sel.getSelectedText(),'中');
	sel.maybeEndSelection();
	sel.selectAll();assert.equal(sel.getSelectedText(),'a中b\n');
});
test('normal screen resize reflows data and selection; alternate never reflows',()=>{
	const t=new Terminal(8,4);
	feed(t,'abcdefghijklm\r\nend');
	t.selection.selectText({row:0,col:2},{row:1,col:3});
	assert.equal(t.selection.getSelectedText(),'cdefghijk');
	t.setSize(5,4);
	assert.equal(t.selection.getSelectedText(),'cdefghijk');
	assert.equal(t.getXtermCursorColumn(),3);
	assert.equal(text(t,0),'abcde');assert.equal(text(t,1),'fghij');assert.equal(text(t,2),'klm');assert.equal(text(t,3),'end');
	t.setSize(13,4);
	assert.equal(t.selection.getSelectedText(),'cdefghijk');
	assert.equal(text(t,0),'abcdefghijklm');assert.equal(text(t,1),'end');
	feed(t,'\x1b[?1049h\x1b[Habcdefgh');
	t.setSize(5,4);
	assert.equal(text(t,0),'abcdefgh');
	feed(t,'\x1b[?1049l');
	assert.equal(text(t,0),'abcde');
});
test('OSC palette setting, precedence, query, special colors and reset',()=>{
	const replies=[],t=new Terminal(8,2,30,{send:b=>replies.push(dec.decode(b))});
	feed(t,'\x1b]4;1;?;16;?;231;?;232;?\x1b\\');
	assert.deepEqual(replies,['\x1b]4;1;rgb:c000/0000/0000\x1b\\','\x1b]4;16;rgb:0000/0000/0000\x1b\\','\x1b]4;231;rgb:ffff/ffff/ffff\x1b\\','\x1b]4;232;rgb:0808/0808/0808\x1b\\']);
	replies.length=0;
	feed(t,'\x1b]4;1;rgb:123/abc/def;1;?\x1b\\\x1b]10;Light Blue\x1b\\\x1b]12;?\x1b\\\x1b]104;1\x1b\\\x1b]4;1;?\x1b\\');
	assert.deepEqual(replies,['\x1b]4;1;rgb:1231/abca/defd\x1b\\','\x1b]12;rgb:adad/d8d8/e6e6\x1b\\','\x1b]4;1;rgb:c000/0000/0000\x1b\\']);
	feed(t,'\x1b[1;31mA\x1b[2mB\x1b[7mC');
	const row=t.screen.rowData.index(0);t.boldIsBright=true;
	assert.deepEqual(t.palette.determineColors(row.cells[0].attr,false,false,false,true),[521,257,256]);
	assert.deepEqual(t.palette.rgbFromIndex(521|1024),{red:43690,green:10922,blue:10922});
	assert.deepEqual(t.palette.determineColors(row.cells[2].attr,true,true,false,true),[257,521|1024,256]);
});
test('BEL-terminated OSC color query replies with BEL',()=>{const replies=[],t=new Terminal(8,2,30,{send:b=>replies.push(dec.decode(b))});feed(t,'\x1b]11;?\x07');assert.deepEqual(replies,['\x1b]11;rgb:0000/0000/0000\x07']);});
test('TerminalPainter paints text with no selection without throwing',()=>{
	const paintSource=readFileSync(new URL('./paint.ts',import.meta.url),'utf8');
	assert.doesNotMatch(paintSource,/\.attr\.(fore|back|deco)\b(?!\s*\()/,
		'paint.ts must invoke CellAttr color accessors as methods');
	const t=new Terminal(16,4);
	feed(t,'hello \x1b[44mworld\x1b[0m\r\nsecond line');
	assert.equal(t.selection.resolved,undefined);
	const metrics=new DrawingMetrics({width:8,ascent:12,descent:4});
	const drawnText=[],filledRects=[];
	const surface={
		metrics,
		clear(){},
		fillRectangle(x,y,w,h,c){filledRects.push([x,y,w,h,c]);},
		drawRectangle(){},
		drawLine(){},
		drawUndercurl(){},
		drawText(items,attr,fg){drawnText.push([items,attr,fg]);},
		getCharEdges(_,cols){return {left:0,right:cols*8};},
	};
	const painter=new TerminalPainter(t,surface);
	assert.doesNotThrow(()=>painter.paint({usableHeight:64}));
	assert.ok(drawnText.length>0,'expected text runs to be drawn');
	assert.ok(filledRects.length>0,'expected colored cell background to be filled');
});
