// DOM counterpart of GTK's bin-window and adjustment coordinate calculations.
// Keep scrolling within the view's own GtkScrolledWindow, not the desktop.
export function scrollViewport(element:HTMLElement):HTMLElement|undefined {
	return element.closest<HTMLElement>('.g-scrolledwindow')??undefined;
}
export function viewportRect(element:HTMLElement,header?:HTMLElement):{left:number;top:number;right:number;bottom:number}|undefined {
	const viewport=scrollViewport(element);
	if(!viewport||!element.getClientRects().length||!viewport.clientWidth||!viewport.clientHeight)return;
	const rect=viewport.getBoundingClientRect();
	const left=rect.left+viewport.clientLeft,top=rect.top+viewport.clientTop;
	return {left,top:Math.max(top,header&&!header.hidden?header.getBoundingClientRect().bottom:top),right:left+viewport.clientWidth,bottom:top+viewport.clientHeight};
}
// gtk_tree_view_scroll_to_cell and gtk_icon_view_scroll_to_item:
// align against the page or perform the minimum necessary adjustment.
export function scrollDelta(start:number,end:number,low:number,high:number,align:boolean,fraction:number,preferStart=false):number {
	if(align)return start-low-(high-low-(end-start))*fraction;
	if(preferStart&&start<low)return start-low;
	if(end>high)return end-high;
	if(start<low)return start-low;
	return 0;
}
export function validAlign(row:number,col:number):boolean {
	return Number.isFinite(row)&&Number.isFinite(col)&&row>=0&&row<=1&&col>=0&&col<=1;
}
