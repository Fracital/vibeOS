// VTE 0.76.6 fonts-pangocairo.cc measure_font and vte.cc
// widget_measure_width/height, widget_size_allocate (GTK3).
// SPDX-License-Identifier: LGPL-3.0-or-later
import type {DrawingMetrics,FontMetrics} from './drawing-cairo.ts';
import type {PtySize} from './pty.ts';

export interface Border {left:number;right:number;top:number;bottom:number}
export type Alignment='start'|'centre'|'end';
export interface FontLayoutMeasurement {
	logical:{width:number;height:number};
	baseline:number;
}
export interface PangoFontMeasurement {
	// All quantities are Pango units, not CSS or device pixels.
	measure(text:string):FontLayoutMeasurement;
	metrics?():{ascent:number;height:number};
}
const ceilPixels=(units:number)=>Math.ceil(units/1024);

// Do not average ASCII widths or substitute a browser font measurement.
export function measureVteFont(layout:PangoFontMeasurement):FontMetrics {
	let width=1,height=1;
	const chars=Array.from({length:94},(_,i)=>String.fromCharCode(0x21+i));
	for(const char of chars){
		const {logical}=layout.measure(char);
		width=Math.max(width,ceilPixels(logical.width));
		height=Math.max(height,ceilPixels(logical.height));
	}
	let ascent=ceilPixels(layout.measure('  '+chars.join(' ')+' ').baseline);
	const metrics=layout.metrics?.();
	if(metrics){
		const a=ceilPixels(metrics.ascent),h=ceilPixels(metrics.height);
		if(a>0&&h>=height){ascent=a;height=h;}
	}
	return {width,ascent,descent:height-ascent};
}

export interface GridAllocation {
	columns:number;rows:number;
	width:number;height:number;
	border:Border;
	usableWidth:number;usableHeight:number;
}
export function gridRequisition(metrics:DrawingMetrics,styleBorder:Border,columns:number,rows:number){
	return {
		width:columns*metrics.cellWidth+styleBorder.left+styleBorder.right,
		height:rows*metrics.cellHeight+styleBorder.top+styleBorder.bottom,
	};
}
export function allocateGrid(metrics:DrawingMetrics,styleBorder:Border,width:number,height:number,
	xalign:Alignment='start',yalign:Alignment='start',yfill=true):GridAllocation {
	const usableWidth=Math.max(0,width-styleBorder.left-styleBorder.right);
	const usableHeight=Math.max(0,height-styleBorder.top-styleBorder.bottom);
	const cols=Math.trunc(usableWidth/metrics.cellWidth),rows=Math.trunc(usableHeight/metrics.cellHeight);
	const spareX=usableWidth-cols*metrics.cellWidth,spareY=usableHeight-rows*metrics.cellHeight;
	const left=xalign==='end'?spareX:xalign==='centre'?Math.trunc(spareX/2):0;
	const top=yalign==='end'?spareY:yalign==='centre'?Math.trunc(spareY/2):0;
	const border={left:styleBorder.left+left,right:styleBorder.right+spareX-left,
		top:styleBorder.top+top,bottom:styleBorder.bottom+(yalign==='start'&&yfill?0:spareY-top)};
	return {columns:Math.max(2,cols),rows:Math.max(1,rows),width,height,border,
		usableWidth:Math.max(0,width-border.left-border.right),usableHeight:Math.max(0,height-border.top-border.bottom)};
}

// The GTK3 VTE 0.76.6 Pty::set_size sends zero pixel fields (pty.cc:276).
// Keep columns/rows logical. In particular never divide them by DPR.
export function gridPtySize(grid:GridAllocation):PtySize {
	return {columns:grid.columns,rows:grid.rows,pixelWidth:0,pixelHeight:0};
}

// Broadway/Cairo renders a logical allocation to a backing surface.
// Transform exactly once; all VTE cell positions and clipping stay logical.
// This is a surface setup primitive, not an alternative glyph rasterizer.
export function prepareGridCanvas(canvas:HTMLCanvasElement,grid:GridAllocation,ratio:number,manageCssSize=true):CanvasRenderingContext2D {
	if(!Number.isFinite(ratio)||ratio<=0)throw RangeError('Invalid backing ratio');
	const w=Math.round(grid.width*ratio),h=Math.round(grid.height*ratio);
	if(canvas.width!==w)canvas.width=w;
	if(canvas.height!==h)canvas.height=h;
	if(manageCssSize){canvas.style.width=grid.width+'px';canvas.style.height=grid.height+'px';}
	const ctx=canvas.getContext('2d',{willReadFrequently:true});
	if(!ctx)throw Error('VTE canvas context unavailable');
	ctx.setTransform(ratio,0,0,ratio,grid.border.left*ratio,grid.border.top*ratio);
	return ctx;
}
