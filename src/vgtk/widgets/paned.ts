// GTK gtk/gtkpaned.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// A DOM separator and pointer capture replace the GDK input window.
import { GtkContainer } from './container';
import { GtkWidget, type WidgetProperties } from './widget';

export class GtkPaned extends GtkContainer {
	private first?: GtkWidget;
	private second?: GtkWidget;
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
			if(!this.allocationFrame)this.allocationFrame=requestAnimationFrame(()=>{this.allocationFrame=0;this.layout();});
		});
		this.observer.observe(this.element);
		this.observer.observe(this.handle);
		this.layout();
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
		const style=getComputedStyle(this.element),vertical=this.vertical();
		const padding=(parseFloat(vertical?style.paddingTop:style.paddingLeft)||0)+(parseFloat(vertical?style.paddingBottom:style.paddingRight)||0);
		const available = (vertical ? this.element.clientHeight : this.element.clientWidth) - padding - this.handleRequisition();
		return Math.max(0, Math.min(Math.max(0, available), Math.round(position)));
	}
	private position(): number {
		const position = this.getProperty<number>('position');
		if (position >= 0) return position;
		return this.first ? (this.vertical() ? this.first.element.offsetHeight : this.first.element.offsetWidth)+this.axisEdges(this.first.element).margin : 0;
	}
	private layout(): void {
		const vertical = this.vertical();
		this.element.style.flexDirection = vertical ? 'column' : 'row';
		this.element.classList.toggle('vertical',vertical);
		this.element.classList.toggle('horizontal',!vertical);
		this.handle.classList.toggle('wide',Boolean(this.getProperty('wide-handle')));
		// gtk_css_gadget_get_preferred_size includes the theme's min-size,
		// padding, border and signed margins; the narrow Adwaita handle's
		// eight-pixel padding is exactly cancelled by its negative margin.
		this.handle.style.flex = '0 0 auto';
		this.handle.style.cursor = vertical ? 'row-resize' : 'col-resize';
		this.handle.style.touchAction = 'none';
		this.handle.hidden = !(this.first && this.second);
		this.handle.setAttribute('aria-orientation', vertical ? 'horizontal' : 'vertical');
		if (this.first) {
			const position = this.getProperty<number>('position');
			// GTK child1_size is the outer allocation, before GtkWidget margins
			// and the child's CSS gadget border/padding are removed. CSS
			// content-box flex-basis instead excludes those edges.
			const child=this.first.element,edges=this.axisEdges(child);
			const decoration=getComputedStyle(child).boxSizing==='border-box'?0:edges.decoration;
			const basis=Math.max(0,this.clamp(position)-edges.margin-decoration);
			const flex=this.second&&position>=0?'0 0 '+basis+'px':'1 1 0';
			if(child.style.flex!==flex)child.style.flex=flex;
			this.first.element.style.minWidth = '0';
			this.first.element.style.minHeight = '0';
			if(this.element.firstElementChild!==this.first.element)this.element.prepend(this.first.element);
		}
		if(this.handle.previousElementSibling!==(this.first?.element??null))this.element.insertBefore(this.handle,this.second?.element??null);
		if (this.second) {
			this.second.element.style.flex = '1 1 0';
			this.second.element.style.minWidth = '0';
			this.second.element.style.minHeight = '0';
			if(this.element.lastElementChild!==this.second.element)this.element.append(this.second.element);
		}
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'orientation' || name === 'position' || name === 'wide-handle') this.layout();
	}
	pack1(child: GtkWidget, _resize = false, _shrink = true): void {
		if (this.first) throw Error('GtkPaned first child already set');
		super.add(child); this.first = child; this.observer.observe(child.element,{box:'border-box'}); this.layout();
	}
	pack2(child: GtkWidget, _resize = true, _shrink = true): void {
		if (this.second) throw Error('GtkPaned second child already set');
		super.add(child); this.second = child; this.layout();
	}
	override add(child: GtkWidget): void { if (this.first) this.pack2(child); else this.pack1(child); }
	override remove(child: GtkWidget): void {
		super.remove(child);
		if (child === this.first) {this.observer.unobserve(child.element);this.first = undefined;}
		if (child === this.second) this.second = undefined;
		this.layout();
	}
	override dispose(): void { this.observer.disconnect();if(this.allocationFrame)cancelAnimationFrame(this.allocationFrame);super.dispose(); }
}
