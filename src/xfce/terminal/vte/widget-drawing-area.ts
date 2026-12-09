// VTE 0.76.6 widget.cc / vte.cc GTK3 draw and size allocation.
// Bind to vgtk's GtkDrawingArea (gtk/gtkdrawingarea.c port). This module
// only owns the VTE grid; the parent controls the logical allocation.
// SPDX-License-Identifier: LGPL-3.0-or-later
import {WidgetGrid} from './widget-grid.ts';
import type {PaintOptions} from './paint.ts';
import type {GridAllocation} from './grid.ts';

export interface DrawingArea {
	readonly canvas:HTMLCanvasElement;
	connect(name:'draw',callback:(sender:unknown,ctx:CanvasRenderingContext2D,width:number,height:number)=>void):number;
	disconnect(id:number):void;
	queueDraw():void;
}
export class VteDrawingArea {
	private readonly drawSignal:number;
	private disposed=false;
	allocation?:GridAllocation;
	constructor(readonly area:DrawingArea,readonly grid:WidgetGrid,readonly options:()=>Omit<PaintOptions,'usableHeight'|'bottomPadding'>=()=>({}),readonly beforeDraw?:()=>void){
		if(area.canvas!==grid.canvas||grid.manageCssSize)throw Error('VTE grid must use the GTK drawing area allocation');
		this.drawSignal=area.connect('draw',(_sender,ctx,width,height)=>{
			if(this.disposed)return;
			beforeDraw?.();
			// GtkDrawingArea sends logical client dimensions and initializes
			// its backing surface. setTransform replaces, never compounds.
			const ratio=ctx.getTransform().a;
			this.allocation=grid.allocate(width,height,ratio);
			grid.paint(this.options());
		});
	}
	queueDraw():void{if(!this.disposed)this.area.queueDraw();}
	dispose():void{
		if(this.disposed)return;
		this.disposed=true;this.area.disconnect(this.drawSignal);this.grid.dispose();
	}
}
