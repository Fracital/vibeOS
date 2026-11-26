// GTK gtk/gtkscrolledwindow.c and gtk/gtkviewport.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Native overflow and adjustments replace GtkScrollbar allocation.
import { GtkBin } from './container';
import { GtkAdjustment } from './adjustment';
import {OverlayScrollbar} from './overlayScrollbar';
import type { GtkWidget, WidgetProperties } from './widget';
import type { RequestedSize } from '../sizeRequest';
// gtk_scrolled_window_measure: collect child requisition for each axis,
// then apply policy and content bounds. Scrollbar gadget contributions
// and the indicator animation are separate, unfinished rendering work.
export function scrollChildRequest(child:RequestedSize,policy:string,propagate:boolean,minContent:number,maxContent:number):RequestedSize{
	let minimum=0,natural=propagate?child.natural:0;
	if(policy==='never')minimum=child.minimum;
	else{
		const min=Math.max(0,minContent),max=maxContent>=0?Math.max(min,maxContent):Number.MAX_SAFE_INTEGER;
		minimum=Math.min(max,min);
		natural=Math.max(min,Math.min(max,natural));
	}
	return {minimum,natural:Math.max(minimum,natural)};
}
const overflow: Record<string, string> = { automatic: 'auto', always: 'scroll', never: 'hidden', external: 'hidden' };
export class GtkViewport extends GtkBin {
	constructor(properties: WidgetProperties = {}) { super(properties, 'viewport');Object.assign(this.element.style,{display:'flex',flexDirection:'column',minHeight:'100%',minWidth:'100%'}); }
	override add(child:GtkWidget):void{super.add(child);child.element.style.flex='1 0 auto';}
}
export type GtkShadowType='none'|'in'|'out'|'etched-in'|'etched-out';
export class GtkScrolledWindow extends GtkBin {
	private readonly horizontal = new GtkAdjustment();
	private readonly vertical = new GtkAdjustment();
	private readonly observer: ResizeObserver;
	private syncing = false;
	private readonly indicators:readonly OverlayScrollbar[];
	constructor(properties: WidgetProperties = {}) {
		super({ 'shadow-type':'none','overlay-scrolling':true, 'hscrollbar-policy': 'automatic', 'vscrollbar-policy': 'automatic', 'propagate-natural-width':false,'propagate-natural-height':false,'min-content-width':-1,'min-content-height':-1,'max-content-width':-1,'max-content-height':-1,...properties }, 'scrolledwindow');
		this.element.style.contain = 'size';
		this.updateShadow();
		this.element.style.position='relative';
		this.indicators=[new OverlayScrollbar(this.element,false),new OverlayScrollbar(this.element,true)];
		this.listen('pointermove',event=>{if(this.getProperty('overlay-scrolling'))for(const i of this.indicators)i.pointer(event as PointerEvent);});
		this.listen('pointerleave',()=>{for(const i of this.indicators)i.leave();});
		this.element.style.minHeight = Math.max(0,this.getProperty<number>('height-request'))+'px';
		this.element.style.minWidth = Math.max(0,this.getProperty<number>('width-request'))+'px';
		this.observer = new ResizeObserver(() => { this.requisition(); this.sync(); });
		this.observer.observe(this.element);
		this.horizontal.connect('value-changed', () => { if (!this.syncing) this.element.scrollLeft = this.horizontal.getValue(); });
		this.vertical.connect('value-changed', () => { if (!this.syncing) this.element.scrollTop = this.vertical.getValue(); });
		this.listen('scroll', () => this.sync());
		this.policy();
		this.requisition();
	}
	// gtk_scrolled_window_set_shadow_type: all non-NONE shadows
	// add the GTK_STYLE_CLASS_FRAME CSS class to the actual CSS node.
	// The theme's border/padding participates in size and scroll allocation.
	private updateShadow():void{
		this.element.classList.toggle('frame',this.getShadowType()!=='none');
	}
	setShadowType(type:GtkShadowType):void{this.setProperty('shadow-type',type);}
	getShadowType():GtkShadowType{return this.getProperty('shadow-type');}
	private policy(): void {
		this.element.style.scrollbarWidth=this.getProperty('overlay-scrolling')?'none':'';
		this.element.style.overflowX = overflow[this.getProperty<string>('hscrollbar-policy')] ?? 'auto';
		this.element.style.overflowY = overflow[this.getProperty<string>('vscrollbar-policy')] ?? 'auto';
	}
	private requisition():void{
		const child=this.getChild();
		const request=(axis:'width'|'height')=>{
			const policy=this.getProperty<string>(axis==='width'?'hscrollbar-policy':'vscrollbar-policy');
			const propagate=this.getProperty<boolean>('propagate-natural-'+axis);
			const size=child?.getProperty('visible')&&(policy==='never'||propagate)?(axis==='width'?child.getPreferredWidth():child.getPreferredHeight()):{minimum:0,natural:0};
			const r=scrollChildRequest(size,policy,propagate,this.getProperty('min-content-'+axis),this.getProperty('max-content-'+axis));
			const explicit=Math.max(0,this.getProperty<number>(axis+'-request'));
			const minimum=Math.max(explicit,r.minimum);
			return {minimum,natural:Math.max(minimum,r.natural)};
		};
		const w=request('width'),h=request('height');
		this.element.style.containIntrinsicSize=w.natural+'px '+h.natural+'px';
		this.element.style.minWidth=w.minimum+'px';this.element.style.minHeight=h.minimum+'px';
	}
	private sync(): void {
		this.syncing = true;
		try {
			for (const [adjustment, total, page, value] of [
				[this.horizontal, this.element.scrollWidth, this.element.clientWidth, this.element.scrollLeft],
				[this.vertical, this.element.scrollHeight, this.element.clientHeight, this.element.scrollTop],
			] as const) {
				adjustment.setProperty('upper', total);
				adjustment.setProperty('page-size', page);
				adjustment.setValue(value);
			}
		} finally { this.syncing = false; }
		for(const [index,indicator] of this.indicators.entries()){
			const policy=this.getProperty<string>(index===0?'hscrollbar-policy':'vscrollbar-policy');
			indicator.sync(Boolean(this.getProperty('overlay-scrolling'))&&['automatic','always'].includes(policy));
		}
	}
	protected override propertyChanged(name: string, value: unknown): void { super.propertyChanged(name, value); if(name==='shadow-type'){this.updateShadow();this.queueResize();} if (name.endsWith('scrollbar-policy')||name==='overlay-scrolling'){this.policy();if(this.indicators)this.sync();} if(this.observer && (/scrollbar-policy$|^(propagate-natural-|min-content-|max-content-)|-request$/.test(name)))this.requisition(); }
	override add(child: GtkWidget): void { super.add(child);if(child.element.classList.contains('g-list')){child.element.style.minHeight='100%';child.element.style.minWidth='100%';} this.observer.observe(child.element); this.requisition(); this.sync(); }
	override remove(child: GtkWidget): void { this.observer.unobserve(child.element); super.remove(child); this.requisition(); this.sync(); }
	getHadjustment(): GtkAdjustment { return this.horizontal; }
	getVadjustment(): GtkAdjustment { return this.vertical; }
	override dispose(): void { this.observer.disconnect(); for(const indicator of this.indicators)indicator.dispose(); this.horizontal.dispose(); this.vertical.dispose(); super.dispose(); }
}
