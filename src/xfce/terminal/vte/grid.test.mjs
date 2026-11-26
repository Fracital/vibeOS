import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DrawingMetrics} from '../../../../.parity/ring-oracle/js/drawing-cairo.js';
import {measureVteFont,gridRequisition,allocateGrid,gridPtySize,prepareGridCanvas} from '../../../../.parity/ring-oracle/js/grid.js';
import {Terminal} from '../../../../.parity/ring-oracle/js/vte.js';
import {TerminalPainter} from '../../../../.parity/ring-oracle/js/paint.js';
const border={left:1,right:1,top:1,bottom:1};
const metrics=new DrawingMetrics({width:8,ascent:13,descent:4});
test('Pango logical extents rounded up per ASCII glyph and authoritative font metrics',()=>{
	const seen=[];
	const m=measureVteFont({measure:text=>{seen.push(text);return {logical:{width:text==='W'?7*1024+1:7*1024,height:16*1024+1},baseline:12*1024+1}},metrics:()=>({ascent:13*1024,height:17*1024})});
	assert.deepEqual(m,{width:8,ascent:13,descent:4});
	assert.equal(seen.length,95);
	assert.equal(seen[0],'!');assert.equal(seen[93],'~');
});
test('GTK3 allocation: 100x40 grid is 802x682 with 8x17 cells and 1px padding',()=>{
	const req=gridRequisition(metrics,border,100,40);
	assert.deepEqual(req,{width:802,height:682});
	const g=allocateGrid(metrics,border,req.width,req.height);
	assert.deepEqual(gridPtySize(g),{columns:100,rows:40,pixelWidth:0,pixelHeight:0});
	assert.deepEqual(g.border,border);
	const reduced=allocateGrid(metrics,border,798,669);
	assert.deepEqual([reduced.columns,reduced.rows],[99,39]);
	const center=allocateGrid(metrics,border,809,698,'centre','centre');
	assert.deepEqual(center.border,{left:4,right:5,top:9,bottom:9});
});
test('one backing transform preserves logical geometry and paints every row at 1x and 2x',()=>{
	const req=gridRequisition(metrics,border,100,40),grid=allocateGrid(metrics,border,req.width,req.height);
	const terminal=new Terminal(100,40);
	terminal.feed(new TextEncoder().encode(Array.from({length:40},(_,i)=>String(i).padStart(2,'0')).join('\r\n')));
	for(const ratio of [1,2]){
		const transforms=[],calls=[];
		const ctx={setTransform:(...a)=>transforms.push(a)};
		const canvas={width:0,height:0,style:{},getContext:()=>ctx};
		assert.equal(prepareGridCanvas(canvas,grid,ratio),ctx);
		assert.deepEqual([canvas.width,canvas.height],[802*ratio,682*ratio]);
		assert.deepEqual(transforms,[[ratio,0,0,ratio,ratio,ratio]]);
		const surface={metrics,clear(){},fillRectangle(){},drawRectangle(){},drawLine(){},drawUndercurl(){},getCharEdges:()=>({left:0,right:8}),drawText:items=>calls.push(...items)};
		new TerminalPainter(terminal,surface).paint({usableHeight:grid.usableHeight,bottomPadding:grid.border.bottom});
		assert.deepEqual([...new Set(calls.map(x=>x.y))],Array.from({length:40},(_,i)=>i*17));
	}
});
