import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Terminal} from '../../../../.parity/ring-oracle/js/vte.js';
import {TerminalPainter} from '../../../../.parity/ring-oracle/js/paint.js';
import {DrawingMetrics,DrawingCairo} from '../../../../.parity/ring-oracle/js/drawing-cairo.js';
import {BidiRow} from '../../../../.parity/ring-oracle/js/bidi.js';
import {isLocalGraphic,drawGraphic} from '../../../../.parity/ring-oracle/js/minifont.js';
const enc=new TextEncoder();
const fixture=()=>{
	const t=new Terminal(8,3),calls=[],metrics=new DrawingMetrics({width:8,ascent:12,descent:4});
	const d={metrics,getCharEdges:(_,cols)=>({left:0,right:cols*8})};
	for(const k of ['clear','fillRectangle','drawRectangle','drawLine','drawUndercurl','drawText'])d[k]=(...args)=>calls.push([k,...args]);
	return {t,d,calls,p:new TerminalPainter(t,d),options:{usableHeight:48}};
};
test('unfocused block is hollow even during blink-off; focused fill and hidden cursor',()=>{
	const {t,p,calls,options}=fixture();
	t.feed(enc.encode('abc'));
	p.paintCursor({...options,cursorBlinkState:false});
	assert.deepEqual(calls.map(c=>c.slice(0,5)),[['drawRectangle',23,-1,10,18]]);
	calls.length=0;t.focused=true;p.paintCursor({...options,cursorBlinkState:false});assert.equal(calls.length,0);
	p.paintCursor(options);assert.deepEqual(calls.map(c=>c.slice(0,5)),[['fillRectangle',24,0,8,16]]);
	calls.length=0;t.feed(enc.encode('\x1b[?25l'));p.paintCursor(options);assert.equal(calls.length,0);
});
test('wide fragment cursor resolves to leading cell; pending wrap is not painted',()=>{
	const {t,p,calls,options}=fixture();
	t.feed(enc.encode('中\x1b[1;2H'));p.paintCursor(options);
	assert.deepEqual(calls.map(c=>c.slice(0,5)),[['drawRectangle',-1,-1,18,18]]);
	calls.length=0;t.feed(enc.encode('\x1b[1;8Hx'));p.paintCursor(options);assert.equal(calls.length,0);
});
test('cursor shape geometry and normal background before foreground',()=>{
	const {t,p,calls,options}=fixture();
	t.feed(enc.encode('\x1b[41;4mab\x1b[0m\x1b[5 q'));p.paint(options);
	assert.equal(calls[0][0],'clear');assert.deepEqual(calls[1].slice(0,5),['fillRectangle',0,0,16,16]);
	assert.ok(calls.find(c=>c[0]==='drawLine'));
	assert.deepEqual(calls.at(-1).slice(0,5),['fillRectangle',16,0,1,16]);
	calls.length=0;t.feed(enc.encode('\x1b[3 q'));p.paintCursor(options);
	assert.deepEqual(calls[0].slice(0,5),['fillRectangle',16,15,8,1]);
});
test('explicit bidi mappings, mixed Unicode dependency is reported',()=>{
	const b=new BidiRow();b.explicit(8,true);
	assert.equal(b.log2vis(0),7);assert.equal(b.vis2log(1),6);assert.equal(b.log2vis(8),-1);
	b.explicit(8,false);assert.equal(b.log2vis(0),0);assert.equal(b.visIsRtl(0),false);
	const {t,p,options}=fixture();t.feed(enc.encode('abc'));p.paint(options);assert.equal(p.ringView.completeBidi,true);
	t.feed(enc.encode('אב'));p.paint(options);assert.equal(p.ringView.completeBidi,false);
});
test('Cairo rectangle primitive geometry; all supported local graphics have an implementation',()=>{
	const calls=[],ctx=new Proxy({}, {get:(o,k)=>o[k]??((...args)=>calls.push([k,...args])),set:(o,k,v)=>(o[k]=v,true)});
	const m=new DrawingMetrics({width:8,ascent:12,descent:4}),color={red:65535,green:0,blue:0};
	const d=new DrawingCairo(ctx,m,{measure:()=>({width:8}),draw:()=>{}});
	d.drawRectangle(-1,-1,10,18,color);assert.ok(calls.some(c=>c[0]==='strokeRect'&&c.slice(1).join(',')==='-0.5,-0.5,9,17'));
	for(let cp=0x2500;cp<=0x1fbaf;cp++)if(isLocalGraphic(cp))assert.doesNotThrow(()=>drawGraphic(d,cp,color,0,0,8,1),'U+'+cp.toString(16));
});
