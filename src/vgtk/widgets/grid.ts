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
	private managedCols='';
	private managedRows='';
	getAttachment(child:GtkWidget):GridAttachment|undefined{
		const attachment=this.attachments.get(child);return attachment&&{...attachment};
	}
	constructor(properties: WidgetProperties = {}) {
		super({ 'row-spacing': 0, 'column-spacing': 0, 'row-homogeneous': false, 'column-homogeneous': false, ...properties }, 'grid');
		this.element.style.display = 'grid';
		this.element.style.boxSizing = 'border-box';
		if (this.getProperty<number>('width-request') < 0) this.element.style.minWidth = '0';
		if (this.getProperty<number>('height-request') < 0) this.element.style.minHeight = '0';
		this.layout();
	}
	private layout(): void {
		this.element.style.rowGap = this.getProperty<number>('row-spacing') + 'px';
		this.element.style.columnGap = this.getProperty<number>('column-spacing') + 'px';
		this.element.style.gridAutoRows = this.getProperty<boolean>('row-homogeneous') ? 'minmax(0, 1fr)' : 'auto';
		this.element.style.gridAutoColumns = this.getProperty<boolean>('column-homogeneous') ? 'minmax(0, 1fr)' : 'auto';
		this.placeVisibleChildren();
	}
	private placeVisibleChildren():void{
		const visible=[...this.attachments].filter(([child])=>child.getProperty<boolean>('visible'));
		const columns=compactGridAxis(visible.map(([,a])=>({start:a.left,span:a.width})));
		const rows=compactGridAxis(visible.map(([,a])=>({start:a.top,span:a.height})));
		let colCount=0,rowCount=0;
		for(let i=0;i<visible.length;i++){
			const [child,a]=visible[i],style=child.element.style;
			const column=(columns[i]+1)+' / span '+a.width,row=(rows[i]+1)+' / span '+a.height;
			if(style.gridColumn!==column)style.gridColumn=column;
			if(style.gridRow!==row)style.gridRow=row;
			colCount=Math.max(colCount,columns[i]+a.width);
			rowCount=Math.max(rowCount,rows[i]+a.height);
		}
		// Use minmax(0, 1fr) for expanding and homogeneous tracks so entries,
		// comboboxes and long labels shrink inside narrow dialogs instead of
		// blowing out past the right edge.
		const colHomogeneous=this.getProperty<boolean>('column-homogeneous');
		const customCols=this.element.style.gridTemplateColumns!==''&&this.element.style.gridTemplateColumns!==this.managedCols;
		if(!customCols){
			if(colHomogeneous&&colCount>0){
				const template='repeat('+colCount+', minmax(0, 1fr))';
				if(this.element.style.gridTemplateColumns!==template)this.element.style.gridTemplateColumns=template;
			}else if(colCount>0){
				const expand=new Array<boolean>(colCount).fill(false);
				for(let i=0;i<visible.length;i++){
					const [child,a]=visible[i];
					if(a.width===1&&child.computeExpand('horizontal'))expand[columns[i]]=true;
				}
				for(let i=0;i<visible.length;i++){
					const [child,a]=visible[i];
					if(a.width>1&&child.computeExpand('horizontal')){
						const start=columns[i],end=start+a.width;
						if(!expand.slice(start,end).some(Boolean))for(let c=start;c<end;c++)expand[c]=true;
					}
				}
				const template=expand.some(Boolean)?expand.map(e=>e?'minmax(0, 1fr)':'auto').join(' '):'';
				if(this.element.style.gridTemplateColumns!==template)this.element.style.gridTemplateColumns=template;
			}else if(this.element.style.gridTemplateColumns){
				this.element.style.gridTemplateColumns='';
			}
			this.managedCols=this.element.style.gridTemplateColumns;
		}
		const rowHomogeneous=this.getProperty<boolean>('row-homogeneous');
		const customRows=this.element.style.gridTemplateRows!==''&&this.element.style.gridTemplateRows!==this.managedRows;
		if(!customRows){
			if(rowHomogeneous&&rowCount>0){
				const template='repeat('+rowCount+', minmax(0, 1fr))';
				if(this.element.style.gridTemplateRows!==template)this.element.style.gridTemplateRows=template;
			}else if(rowCount>0){
				const expand=new Array<boolean>(rowCount).fill(false);
				for(let i=0;i<visible.length;i++){
					const [child,a]=visible[i];
					if(a.height===1&&child.computeExpand('vertical'))expand[rows[i]]=true;
				}
				for(let i=0;i<visible.length;i++){
					const [child,a]=visible[i];
					if(a.height>1&&child.computeExpand('vertical')){
						const start=rows[i],end=start+a.height;
						if(!expand.slice(start,end).some(Boolean))for(let r=start;r<end;r++)expand[r]=true;
					}
				}
				const template=expand.some(Boolean)?expand.map(e=>e?'minmax(0, 1fr)':'auto').join(' '):'';
				if(this.element.style.gridTemplateRows!==template)this.element.style.gridTemplateRows=template;
			}else if(this.element.style.gridTemplateRows){
				this.element.style.gridTemplateRows='';
			}
			this.managedRows=this.element.style.gridTemplateRows;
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
