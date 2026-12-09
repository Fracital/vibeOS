// GTK gtk/gtkbbox.c: child requisition and primary/secondary packing.
// DOM child metrics are used pending the exact Pango/Cairo renderer.
import { GtkBox } from './box';
import type { GtkWidget,WidgetProperties } from './widget';
export interface ButtonRequisition {width:number;height:number;nonHomogeneous?:boolean}
export interface ButtonBoxStyle {minWidth:number;minHeight:number;padX:number;padY:number}
export function buttonBoxChildRequisition(children:readonly ButtonRequisition[],style:ButtonBoxStyle,homogeneous=false):{width:number;height:number}[]{
	const padded=children.map(c=>({width:c.width+2*style.padX,height:c.height+2*style.padY,nonHomogeneous:c.nonHomogeneous}));
	const n=Math.max(1,padded.length),avgW=Math.trunc(padded.reduce((a,c)=>a+c.width,0)/n),avgH=Math.trunc(padded.reduce((a,c)=>a+c.height,0)/n);
	const shares=(c:typeof padded[number],axis:'width'|'height',avg:number)=>homogeneous||(!c.nonHomogeneous&&c[axis]<avg*1.5);
	const width=Math.max(style.minWidth,...padded.filter(c=>shares(c,'width',avgW)).map(c=>c.width));
	const height=Math.max(style.minHeight,...padded.filter(c=>shares(c,'height',avgH)).map(c=>c.height));
	return padded.map(c=>({width:shares(c,'width',avgW)?width:c.width,height:shares(c,'height',avgH)?height:c.height}));
}
export class GtkButtonBox extends GtkBox {
	private secondary=new Set<GtkWidget>();
	private assigned=new Map<GtkWidget,{boxSizing:string;minWidth:string;minHeight:string;width:string;height:string}>();
	private nonHomogeneous=new Set<GtkWidget>();
	private observer:ResizeObserver;
	private queued=false;
	private buttonBoxDisposed=false;
	constructor(properties:WidgetProperties={}){
		super({'layout-style':'edge',...properties});
		this.element.classList.add('g-buttonbox');
		this.observer=new ResizeObserver(()=>this.queueRequisition());
		this.observer.observe(this.element);
		this.arrange();
	}
	private queueRequisition():void {
		if(this.queued||this.buttonBoxDisposed)return;
		this.queued=true;
		queueMicrotask(()=>{this.queued=false;if(!this.buttonBoxDisposed&&this.element.isConnected)this.requisition();});
	}
	setLayout(style:string):void{this.setProperty('layout-style',style);}
	setChildSecondary(child:GtkWidget,secondary:boolean):void{
		if(!this.children.includes(child))throw Error('Button is not a child');
		if(secondary)this.secondary.add(child);else this.secondary.delete(child);
		this.arrange();this.queueRequisition();
	}
	getChildSecondary(child:GtkWidget):boolean{return this.secondary.has(child);}
	setChildNonHomogeneous(child:GtkWidget,value:boolean):void{
		if(!this.children.includes(child))throw Error('Button is not a child');
		if(value)this.nonHomogeneous.add(child);else this.nonHomogeneous.delete(child);
		this.queueRequisition();
	}
	override packStart(child:GtkWidget,expand=false,fill=true,padding=0):void{
		super.packStart(child,expand,fill,padding);this.arrange();this.queueRequisition();
	}
	override packEnd(child:GtkWidget,expand=false,fill=true,padding=0):void{
		super.packEnd(child,expand,fill,padding);this.arrange();this.queueRequisition();
	}
	override reorderChild(child:GtkWidget,position:number):void{super.reorderChild(child,position);this.arrange();this.queueRequisition();}
	override remove(child:GtkWidget):void{
		this.secondary.delete(child);this.nonHomogeneous.delete(child);
		this.restoreRequisition(child);
		super.remove(child);this.arrange();this.queueRequisition();
	}
	private arrange():void{
		if(!this.secondary)return;
		// GtkButtonBox allocates its independently measured primary and
		// secondary groups, even when its GtkBox homogeneous flag is set.
		this.element.style.display='flex';
		this.element.style.minWidth='0';
		this.element.style.boxSizing='border-box';
		const layout=this.getProperty<string>('layout-style'),vertical=this.getProperty('orientation')==='vertical';
		const primary=this.children.filter(c=>!this.secondary.has(c)),secondary=this.children.filter(c=>this.secondary.has(c));
		const ordered=layout==='end'||layout==='center'?[...secondary,...primary]:[...primary,...secondary];
		for(const child of ordered){
			this.element.append(child.element);
			child.element.style.order=String(ordered.indexOf(child));
			child.element.style.marginInlineStart=child.getProperty<number>('margin-start')+'px';
			child.element.style.marginInlineEnd=child.getProperty<number>('margin-end')+'px';
			child.element.style.marginTop=child.getProperty<number>('margin-top')+'px';
			child.element.style.marginBottom=child.getProperty<number>('margin-bottom')+'px';
			child.element.style.flexGrow=layout==='expand'?'1':'0';
			child.element.style.flexShrink=layout==='expand'?'1':'0';
			child.element.style.flexBasis=layout==='expand'?'0px':'auto';
		}
		this.element.style.justifyContent=layout==='spread'?'space-evenly':layout==='edge'?'space-between':layout==='end'?'flex-end':layout==='center'?'center':'flex-start';
		if(primary.length&&secondary.length&&(layout==='start'||layout==='end'||layout==='center')){
			const first=layout==='start'?secondary[0]:primary[0];
			if(vertical)first.element.style.marginTop='auto';else first.element.style.marginInlineStart='auto';
		}
		this.element.classList.toggle('linked',layout==='expand');
		this.element.style.gap=layout==='expand'?'0':this.getProperty<number>('spacing')+'px';
	}
	// Restore the GTK CSS content-box minima before measuring again.
	// Otherwise the previous allocation's border-box changes the meaning
	// of theme min-width/min-height and feeds the allocation back into
	// the next requisition. Preserve a caller's intervening inline edits.
	private restoreRequisition(child:GtkWidget):void{
		const old=this.assigned.get(child);if(!old)return;
		const style=child.element.style;
		if(style.boxSizing==='border-box')style.boxSizing=old.boxSizing;
		if(style.minWidth===old.width)style.minWidth=old.minWidth;
		if(style.minHeight===old.height)style.minHeight=old.minHeight;
		this.assigned.delete(child);
	}
	// Called before initial transient size measurement and when fonts/layout change.
	requisition():void{
		if(!this.element.isConnected)return;
		for(const child of this.children)this.restoreRequisition(child);
		if(this.getProperty('layout-style')==='expand')return;
		const children=this.children.filter(child=>child.getProperty<boolean>('visible'));
		const style=getComputedStyle(this.element);
		const number=(name:string,fallback:number)=>{const v=parseFloat(style.getPropertyValue('--vgtk-buttonbox-'+name));return Number.isFinite(v)?v:fallback;};
		const specs=children.map(child=>{
			const w=child.getPreferredWidth().minimum,h=child.getPreferredHeight().minimum;
			return {width:Math.max(w,child.getProperty<number>('width-request')),height:Math.max(h,child.getProperty<number>('height-request')),nonHomogeneous:this.nonHomogeneous.has(child)};
		});
		const sizes=buttonBoxChildRequisition(specs,{minWidth:number('child-min-width',72),minHeight:number('child-min-height',27),padX:number('child-internal-pad-x',4),padY:number('child-internal-pad-y',0)},this.getProperty('homogeneous'));
		for(const [i,child] of children.entries()){
			const style=child.element.style,width=sizes[i].width+'px',height=sizes[i].height+'px';
			this.assigned.set(child,{boxSizing:style.boxSizing,minWidth:style.minWidth,minHeight:style.minHeight,width,height});
			style.boxSizing='border-box';style.minWidth=width;style.minHeight=height;
		}
	}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(['layout-style','orientation','homogeneous','spacing'].includes(name)){this.arrange();this.queueRequisition();}
	}
	override dispose():void{this.buttonBoxDisposed=true;this.observer.disconnect();super.dispose();}
}
