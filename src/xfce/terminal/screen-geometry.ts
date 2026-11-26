// xfce4-terminal c99590fe terminal-screen.c:
// terminal_screen_get_geometry, terminal_screen_set_window_geometry_hints,
// terminal_screen_force_resize_window. GTK 3.24 gdkwindow.c resize-inc
// constraint for terminal hints (base/min/inc, no aspect/max hints).
// SPDX-License-Identifier: GPL-2.0-or-later
import type {DrawingMetrics} from './vte/drawing-cairo.ts';
import type {Border} from './vte/grid.ts';
export interface Size {width:number;height:number}
export interface TerminalGeometryHints {
	baseWidth:number;baseHeight:number;minWidth:number;minHeight:number;
	widthInc:number;heightInc:number;
}
export function terminalScreenGeometryHints(metrics:DrawingMetrics,grid:{columns:number;rows:number},
	vboxRequest:Size,vboxAllocation:Size,toplevelAllocation:Size):TerminalGeometryHints{
	const widthInc=metrics.cellWidth,heightInc=metrics.cellHeight;
	const chromeWidth=vboxRequest.width-widthInc*grid.columns;
	const chromeHeight=vboxRequest.height-heightInc*grid.rows;
	const csdWidth=toplevelAllocation.width-vboxAllocation.width;
	const csdHeight=toplevelAllocation.height-vboxAllocation.height;
	const baseWidth=chromeWidth+csdWidth,baseHeight=chromeHeight+csdHeight;
	return {baseWidth,baseHeight,widthInc,heightInc,minWidth:baseWidth+widthInc*4,minHeight:baseHeight+heightInc};
}
export function terminalScreenForceResizeWindow(metrics:DrawingMetrics,border:Border,columns:number,rows:number,
	current:{columns:number;rows:number},vboxRequest:Size,terminalRequest:Size):Size{
	if(columns<1)columns=current.columns;
	if(rows<1)rows=current.rows;
	return {
		width:Math.max(0,vboxRequest.width-terminalRequest.width)+border.left+border.right+metrics.cellWidth*columns,
		height:Math.max(0,vboxRequest.height-terminalRequest.height)+border.top+border.bottom+metrics.cellHeight*rows,
	};
}
// gtk_window_compute_hints clamps the configured min against the actual
// window requisition. gtk_window_constrain_size then floors to base+N*inc.
export function constrainTerminalWindow(request:Size,hints:TerminalGeometryHints,minRequest:Size,ignoreResizeInc=false):Size{
	const w=Math.max(request.width,Math.max(hints.minWidth,minRequest.width));
	const h=Math.max(request.height,Math.max(hints.minHeight,minRequest.height));
	const x=ignoreResizeInc?1:Math.max(1,hints.widthInc),y=ignoreResizeInc?1:Math.max(1,hints.heightInc);
	return {width:hints.baseWidth+Math.trunc((w-hints.baseWidth)/x)*x,
		height:hints.baseHeight+Math.trunc((h-hints.baseHeight)/y)*y};
}
