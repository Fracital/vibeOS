// VTE 0.76.6 vte.cc: widget_measure_width/height, widget_size_allocate,
// widget_draw and draw. GTK3 grid surface; window chrome, IM preedit,
// widget event routing and incremental damage remain outside this module.
// SPDX-License-Identifier: LGPL-3.0-or-later
import {DrawingCairo,DrawingMetrics,type FontStyle} from './drawing-cairo.ts';
import {PangoFontRasterizer,type GuestFontLayouts} from './fonts-pangocairo.ts';
import {allocateGrid,gridPtySize,gridRequisition,prepareGridCanvas,type Border,type GridAllocation} from './grid.ts';
import {TerminalPainter,type PaintOptions} from './paint.ts';
import {DEFAULT_BG} from './color-triple.ts';
import type {Terminal} from './vte.ts';
import type {PtySize} from './pty.ts';
import type {BidiEngine} from './bidi.ts';

export class WidgetGrid {
	readonly fonts:PangoFontRasterizer;
	readonly metrics:DrawingMetrics;
	private allocation?:GridAllocation;
	private ratio=1;
	private cachedCtx?:CanvasRenderingContext2D;
	private cachedDraw?:DrawingCairo;
	private cachedPainter?:TerminalPainter;
	constructor(readonly canvas:HTMLCanvasElement,readonly terminal:Terminal,service:GuestFontLayouts,
		descriptions:Record<FontStyle,string>,readonly styleBorder:Border,readonly onResize?:(size:PtySize)=>void,
		readonly bidi?:BidiEngine,widthScale=1,heightScale=1,readonly manageCssSize=true){
		this.fonts=new PangoFontRasterizer(service,descriptions);
		this.metrics=new DrawingMetrics(this.fonts.metrics.normal,widthScale,heightScale);
	}
	requisition(columns=this.terminal.columns,rows=this.terminal.rows){
		return gridRequisition(this.metrics,this.styleBorder,columns,rows);
	}
	allocate(width:number,height:number,ratio:number):GridAllocation{
		const old=this.allocation;
		const grid=allocateGrid(this.metrics,this.styleBorder,width,height);
		this.allocation=grid;this.ratio=ratio;
		if(this.terminal.columns!==grid.columns||this.terminal.rows!==grid.rows)
			this.terminal.setSize(grid.columns,grid.rows);
		if(!old||old.columns!==grid.columns||old.rows!==grid.rows)this.onResize?.(gridPtySize(grid));
		return grid;
	}
	paint(options:Omit<PaintOptions,'usableHeight'|'bottomPadding'>={}):void{
		const grid=this.allocation;if(!grid)throw Error('VTE widget not allocated');
		const ctx=prepareGridCanvas(this.canvas,grid,this.ratio,this.manageCssSize);
		if(ctx!==this.cachedCtx||!this.cachedDraw||!this.cachedPainter){
			this.cachedCtx=ctx;
			this.cachedDraw=new DrawingCairo(ctx,this.metrics,this.fonts,this.bidi,this.fonts.metrics);
			this.cachedPainter=new TerminalPainter(this.terminal,this.cachedDraw,this.bidi);
		}
		// In GTK3 the style border belongs to the allocation; the Cairo
		// origin is the grid's top-left. Clear the full widget once.
		this.cachedDraw.clear(-grid.border.left,-grid.border.top,grid.width,grid.height,
			this.terminal.palette.rgbFromIndex(DEFAULT_BG),options.backgroundAlpha??1);
		this.cachedPainter.paint({...options,skipClear:true,
			usableHeight:grid.usableHeight,bottomPadding:grid.border.bottom});
	}
	dispose():void{this.cachedCtx=undefined;this.cachedDraw=undefined;this.cachedPainter=undefined;this.fonts.dispose();}
}
