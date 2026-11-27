// GTK gtk/gtkgrid.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// CSS grid replaces Gdk allocation; negative tracks and baseline rows are pending.
import { GtkContainer } from './container';
import type { GtkWidget, WidgetProperties } from './widget';
export interface GridAttachment {left:number;top:number;width:number;height:number}
// gtk_grid_request_compute_expand/position skip lines with no visible
// child, including lines between two occupied attachments. A visible span
// occupies every line it covers. Keep GTK attachment coordinates intact;
// only the CSS placement is compacted, so show/hide never changes the ABI.
export function compactGridAxis(spans:readonly {start:number;span:number}[]):number[]{
	const intervals=spans.map(({start,span})=>({start,end:start+span})).sort((a,b)=>a.start-b.start);
	const merged:{start:number;end:number;offset:number}[]=[];
	let count=0;
	for(const interval of intervals){
		const last=merged[merged.length-1];
		if(last&&interval.start<=last.end){count+=Math.max(0,interval.end-last.end);last.end=Math.max(last.end,interval.end);}
		else{merged.push({...interval,offset:count});count+=interval.end-interval.start;}
	}
	return spans.map(({start})=>{const interval=merged.find(i=>start>=i.start&&start<i.end)!;return interval.offset+start-interval.start;});
}
export class GtkGrid extends GtkContainer {
	private readonly attachments=new Map<GtkWidget,GridAttachment>();
	getAttachment(child:GtkWidget):GridAttachment|undefined{
		const attachment=this.attachments.get(child);return attachment&&{...attachment};
	}
	constructor(properties: WidgetProperties = {}) {
		super({ 'row-spacing': 0, 'column-spacing': 0, 'row-homogeneous': false, 'column-homogeneous': false, ...properties }, 'grid');
		this.element.style.display = 'grid';
		this.layout();
	}
	private layout(): void {
		this.element.style.rowGap = this.getProperty<number>('row-spacing') + 'px';
		this.element.style.columnGap = this.getProperty<number>('column-spacing') + 'px';
		this.element.style.gridAutoRows = this.getProperty<boolean>('row-homogeneous') ? '1fr' : 'auto';
		this.element.style.gridAutoColumns = this.getProperty<boolean>('column-homogeneous') ? '1fr' : 'auto';
	}
	private placeVisibleChildren():void{
		const visible=[...this.attachments].filter(([child])=>child.getProperty<boolean>('visible'));
		const columns=compactGridAxis(visible.map(([,a])=>({start:a.left,span:a.width})));
		const rows=compactGridAxis(visible.map(([,a])=>({start:a.top,span:a.height})));
		for(let i=0;i<visible.length;i++){
			const [child,a]=visible[i],style=child.element.style;
			const column=(columns[i]+1)+' / span '+a.width,row=(rows[i]+1)+' / span '+a.height;
			if(style.gridColumn!==column)style.gridColumn=column;
			if(style.gridRow!==row)style.gridRow=row;
		}
	}
	override queueResize():void{
		this.placeVisibleChildren();
		super.queueResize();
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['row-spacing', 'column-spacing', 'row-homogeneous', 'column-homogeneous'].includes(name)) this.layout();
	}
	attach(child: GtkWidget, left: number, top: number, width = 1, height = 1): void {
		if (![left,top,width,height,left+width,top+height].every(Number.isSafeInteger) || left < 0 || top < 0 || width < 1 || height < 1) throw new RangeError('Unsupported grid attachment');
		super.add(child);
		this.attachments.set(child,{left,top,width,height});
		this.queueResize();
	}
	override remove(child:GtkWidget):void{
		this.attachments.delete(child);
		child.element.style.removeProperty('grid-column');
		child.element.style.removeProperty('grid-row');
		super.remove(child);
	}
}
