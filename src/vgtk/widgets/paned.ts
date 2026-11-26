// GTK gtk/gtkpaned.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// A DOM separator and pointer capture replace the GDK input window.
import { GtkContainer } from './container';
import { GtkWidget, type WidgetProperties } from './widget';

export interface PanedPacking {resize:boolean;shrink:boolean}
// gtk_paned_compute_position: the allocation excludes the handle gadget.
export function computePanedPosition(allocation:number,firstReq:number,secondReq:number,first:PanedPacking,second:PanedPacking,position=-1,lastAllocation=0):number {
	const minimum=first.shrink?0:firstReq;
	const maximum=Math.max(minimum,second.shrink?allocation:Math.max(1,allocation-secondReq));
	let result=position;
	if(position<0){
		if(first.resize&&!second.resize)result=Math.max(0,allocation-secondReq);
		else if(!first.resize&&second.resize)result=firstReq;
		else result=Math.floor(allocation*(firstReq+secondReq?firstReq/(firstReq+secondReq):0.5)+0.5);
	}else if(lastAllocation>0){
		if(first.resize&&!second.resize)result=position+allocation-lastAllocation;
		else if(first.resize||!second.resize)result=Math.floor(allocation*position/lastAllocation+0.5);
	}
	return Math.max(minimum,Math.min(maximum,result));
}

export class GtkPaned extends GtkContainer {
	private first?: GtkWidget;
	private second?: GtkWidget;
	private firstPacking:PanedPacking={resize:false,shrink:true};
	private secondPacking:PanedPacking={resize:true,shrink:true};
	private lastAllocation=0;
	private lastPosition=0;
	private layoutBusy=false;
	private readonly themeChanged=()=>this.scheduleLayout();
	private readonly handle: HTMLElement;
	private readonly observer: ResizeObserver;
	private allocationFrame=0;
	private dragging?: { pointer: number; coordinate: number; position: number };
	constructor(properties: WidgetProperties = {}) {
		super({ orientation: 'horizontal', position: -1, 'wide-handle': false, ...properties }, 'paned');
		this.element.style.display = 'flex';
		this.element.style.minWidth = '0';
		this.element.style.minHeight = '0';
		this.handle = document.createElement('div');
		this.handle.className = 'g-separator';
		// The CSS gadget's margin allocation is separate from its border
		// (input) allocation. Keep the latter above the adjacent child.
		this.handle.style.boxSizing = 'content-box';
		this.handle.style.position = 'relative';
		this.handle.style.zIndex = '1';
		this.handle.tabIndex = 0;
		this.handle.setAttribute('role', 'separator');
		this.element.append(this.handle);
		this.listen('pointerdown', event => {
			const pointer = event as PointerEvent;
			if (pointer.button !== 0) return;
			this.dragging = { pointer: pointer.pointerId, coordinate: this.coordinate(pointer), position: this.position() };
			this.handle.setPointerCapture(pointer.pointerId);
			pointer.preventDefault();
		}, this.handle);
		this.listen('pointermove', event => {
			const pointer = event as PointerEvent;
			if (this.dragging?.pointer !== pointer.pointerId) return;
			this.setProperty('position', this.clamp(this.dragging.position + this.coordinate(pointer) - this.dragging.coordinate));
		}, this.handle);
		for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) this.listen(name, () => { this.dragging = undefined; }, this.handle);
		this.listen('keydown', event => {
			const key = event as KeyboardEvent;
			const delta = key.key === 'ArrowLeft' || key.key === 'ArrowUp' ? -1 : key.key === 'ArrowRight' || key.key === 'ArrowDown' ? 1 : 0;
			if (delta) { this.setProperty('position', this.clamp(this.position() + delta * (key.shiftKey ? 10 : 1))); key.preventDefault(); }
		}, this.handle);
		// Allocation may change an observed child in response to its border
		// change. Defer to the next frame rather than re-entering the
		// ResizeObserver delivery phase.
		this.observer = new ResizeObserver(() => {
			this.scheduleLayout();
		});
		this.observer.observe(this.element);
		this.observer.observe(this.handle);
		this.connect('queue-resize',()=>this.scheduleLayout());
		this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.themeChanged);
		this.layout();
	}
	private scheduleLayout():void{if(!this.allocationFrame)this.allocationFrame=requestAnimationFrame(()=>{this.allocationFrame=0;this.layout();});}
	private available():number{
		const style=getComputedStyle(this.element),vertical=this.vertical();
		const padding=(parseFloat(vertical?style.paddingTop:style.paddingLeft)||0)+(parseFloat(vertical?style.paddingBottom:style.paddingRight)||0);
		return Math.max(0,Math.round((vertical?this.element.clientHeight:this.element.clientWidth)-padding-this.handleRequisition()));
	}
	private vertical(): boolean { return this.getProperty('orientation') === 'vertical'; }
	private coordinate(event: PointerEvent): number { return this.vertical() ? event.clientY : event.clientX; }
	private handleRequisition():number {
		if(this.handle.hidden)return 0;
		const style=getComputedStyle(this.handle),rect=this.handle.getBoundingClientRect(),vertical=this.vertical();
		const margins=vertical?[style.marginTop,style.marginBottom]:[style.marginLeft,style.marginRight];
		return Math.max(0,Math.round((vertical?rect.height:rect.width)+margins.reduce((sum,value)=>sum+(parseFloat(value)||0),0)));
	}
	private axisEdges(element:HTMLElement):{margin:number;decoration:number}{
		const style=getComputedStyle(element),vertical=this.vertical();
		const sum=(names:string[])=>names.reduce((total,name)=>total+(parseFloat(style.getPropertyValue(name))||0),0);
		const sides=vertical?['top','bottom']:['left','right'];
		return {margin:sum(sides.map(side=>'margin-'+side)),decoration:sum(sides.flatMap(side=>['padding-'+side,'border-'+side+'-width']))};
	}
	private clamp(position: number): number {
		return Math.max(0,Math.min(this.available(),Math.round(position)));
	}
	private position():number{return this.lastAllocation>0?this.lastPosition:Math.max(0,this.getProperty<number>('position'));}
	private childRequest(child:GtkWidget):number{
		const size=this.vertical()?child.getPreferredHeight():child.getPreferredWidth();
		return size.minimum+this.axisEdges(child.element).margin;
	}
	private layout(): void {
		if(this.layoutBusy)return;this.layoutBusy=true;
		try{
			const vertical = this.vertical();
			this.element.style.flexDirection = vertical ? 'column' : 'row';
			this.element.classList.toggle('vertical',vertical);
			this.element.classList.toggle('horizontal',!vertical);
			this.handle.classList.toggle('wide',Boolean(this.getProperty('wide-handle')));
			this.handle.style.flex = '0 0 auto';
			this.handle.style.cursor = vertical ? 'row-resize' : 'col-resize';
			this.handle.style.touchAction = 'none';
			this.handle.setAttribute('aria-orientation', vertical ? 'horizontal' : 'vertical');
			const first=this.first,second=this.second;
			const both=Boolean(first?.getProperty('visible')&&second?.getProperty('visible'));
			this.handle.hidden=!both;
			this.handle.style.display=both?'':'none';
			if(first&&this.element.firstElementChild!==first.element)this.element.prepend(first.element);
			if(this.handle.previousElementSibling!==(first?.element??null))this.element.insertBefore(this.handle,second?.element??null);
			if(second&&this.element.lastElementChild!==second.element)this.element.append(second.element);
			for(const child of [first,second])if(child){
				child.element.removeAttribute('data-vgtk-pane-collapsed');
				child.element.setAttribute('data-vgtk-paned-child','');
			}
			if(!both||!first||!second||!this.element.isConnected||!this.element.getClientRects().length){
				for(const child of [first,second])if(child)child.element.style.flex='1 1 0';
				this.lastAllocation=0;return;
			}
			const available=this.available();
			if(available<=0)return;
			const request=this.getProperty<number>('position'),explicit=request>=0;
			const firstReq=!explicit||!this.firstPacking.shrink?this.childRequest(first):0;
			const secondReq=!explicit||!this.secondPacking.shrink?this.childRequest(second):0;
			const position=computePanedPosition(available,firstReq,secondReq,this.firstPacking,this.secondPacking,
				explicit&&this.lastAllocation>0?this.lastPosition:request,explicit?this.lastAllocation:0);
			this.lastAllocation=available;this.lastPosition=position;
			// CSS flex-basis is content-box unless the child explicitly uses
			// border-box. GTK's pane split includes the child's margin box.
			const allocate=(child:GtkWidget,extent:number)=>{
				const edges=this.axisEdges(child.element),borderBox=getComputedStyle(child.element).boxSizing==='border-box';
				child.element.style.flex='0 0 '+Math.max(0,extent-edges.margin-(borderBox?0:edges.decoration))+'px';
				child.element.toggleAttribute('data-vgtk-pane-collapsed',extent<=0);
			};
			allocate(first,position);allocate(second,available-position);
		}finally{this.layoutBusy=false;}
	}

	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if(name==='orientation'||name==='position')this.lastAllocation=0;
		if (name === 'orientation' || name === 'position' || name === 'wide-handle') this.layout();
	}
	pack1(child: GtkWidget, resize = false, shrink = true): void {
		if (this.first) throw Error('GtkPaned first child already set');
		super.add(child); this.first = child;this.firstPacking={resize,shrink};this.lastAllocation=0; this.observer.observe(child.element,{box:'border-box'}); this.layout();
	}
	pack2(child: GtkWidget, resize = true, shrink = true): void {
		if (this.second) throw Error('GtkPaned second child already set');
		super.add(child); this.second = child;this.secondPacking={resize,shrink};this.lastAllocation=0;this.observer.observe(child.element,{box:'border-box'});this.layout();
	}
	override add(child: GtkWidget): void { if (this.first) this.pack2(child); else this.pack1(child); }
	override remove(child: GtkWidget): void {
		super.remove(child);
		if (child === this.first) {this.observer.unobserve(child.element);this.first = undefined;}
		if (child === this.second) {this.observer.unobserve(child.element);this.second = undefined;}
		child.element.removeAttribute('data-vgtk-paned-child');child.element.removeAttribute('data-vgtk-pane-collapsed');this.lastAllocation=0;
		this.layout();
	}
	override dispose(): void { this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.themeChanged);this.observer.disconnect();if(this.allocationFrame)cancelAnimationFrame(this.allocationFrame);super.dispose(); }
}
