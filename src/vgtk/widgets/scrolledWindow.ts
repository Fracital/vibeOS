// GTK gtk/gtkscrolledwindow.c and gtk/gtkviewport.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// DOM children use native overflow; GtkScrollable children own logical adjustments.
import { GtkBin } from './container';
import { GtkAdjustment } from './adjustment';
import {OverlayScrollbar} from './overlayScrollbar';
import {GtkScrollbar} from './scrollbar';
import {scrollbarPlacementSide,type GtkCornerType} from './scrollbarPlacement';
export type {GtkCornerType} from './scrollbarPlacement';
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
// GTK GtkScrollable interface: a widget owns the content allocation and
// updates the adjustments in its own logical units. The scrolled window
// installs adjustments; it must not overwrite them with DOM scroll extents.
export interface GtkScrollable {
	getHadjustment():GtkAdjustment|null;
	getVadjustment():GtkAdjustment|null;
	setHadjustment(adjustment:GtkAdjustment|null):void;
	setVadjustment(adjustment:GtkAdjustment|null):void;
}
function isScrollable(child:GtkWidget):child is GtkWidget&GtkScrollable{
	const c=child as GtkWidget&Partial<GtkScrollable>;
	return typeof c.getHadjustment==='function'&&typeof c.getVadjustment==='function'&&typeof c.setHadjustment==='function'&&typeof c.setVadjustment==='function';
}
export type GtkShadowType='none'|'in'|'out'|'etched-in'|'etched-out';
export class GtkScrolledWindow extends GtkBin {
	private horizontal:GtkAdjustment;
	private vertical:GtkAdjustment;
	private owned:[boolean,boolean];
	private adjustmentSignals:[number[],number[]]=[[],[]];
	private logical?:GtkWidget&GtkScrollable;
	private bars?:[GtkScrollbar,GtkScrollbar];
	private childGridArea='';
	private previousDisplay='';
	private layoutBusy=false;
	private readonly themeChanged=()=>{this.requisition();this.queueResize();};
	private readonly observer: ResizeObserver;
	private syncing = false;
	private indicators:OverlayScrollbar[]=[];
	constructor(properties: WidgetProperties = {}) {
		super({ 'shadow-type':'none','overlay-scrolling':true,'window-placement':'top-left', 'hscrollbar-policy': 'automatic', 'vscrollbar-policy': 'automatic', 'propagate-natural-width':false,'propagate-natural-height':false,'min-content-width':-1,'min-content-height':-1,'max-content-width':-1,'max-content-height':-1,...properties }, 'scrolledwindow');
		this.horizontal=properties.hadjustment instanceof GtkAdjustment?properties.hadjustment:new GtkAdjustment();
		this.vertical=properties.vadjustment instanceof GtkAdjustment?properties.vadjustment:new GtkAdjustment();
		this.owned=[!(properties.hadjustment instanceof GtkAdjustment),!(properties.vadjustment instanceof GtkAdjustment)];
		this.element.style.contain = 'size';
		this.updateShadow();
		this.element.style.position='relative';
		this.listen('pointermove',event=>{if(this.getProperty('overlay-scrolling'))for(const i of this.indicators)i.pointer(event as PointerEvent);});
		this.listen('pointerleave',()=>{for(const i of this.indicators)i.leave();});
		this.element.style.minHeight = Math.max(0,this.getProperty<number>('height-request'))+'px';
		this.element.style.minWidth = Math.max(0,this.getProperty<number>('width-request'))+'px';
		this.element.style.maxWidth = '100%';
		this.element.style.boxSizing = 'border-box';
		this.observer = new ResizeObserver(() => { this.requisition(); this.sync(); });
		this.observer.observe(this.element);
		this.connect('queue-resize',()=>this.requisition());
		this.bindAdjustment(0);this.bindAdjustment(1);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.themeChanged);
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
	setPlacement(placement:GtkCornerType):void{
		if(!['top-left','top-right','bottom-left','bottom-right'].includes(placement))throw Error('Invalid GtkScrolledWindow placement');
		this.setProperty('window-placement',placement);
	}
	getPlacement():GtkCornerType{return this.getProperty('window-placement');}
	unsetPlacement():void{this.setPlacement('top-left');}
	private bindAdjustment(index:0|1):void{
		const a=index===0?this.horizontal:this.vertical;
		this.adjustmentSignals[index]=[a.connect('value-changed',()=>{
			if(this.logical||this.syncing)return;
			if(index===0)this.element.scrollLeft=a.getValue();else this.element.scrollTop=a.getValue();
		}),a.connect('changed',()=>{if(this.logical&&!this.syncing){this.requisition();this.queueResize();}})];
	}
	private replaceAdjustment(index:0|1,next:GtkAdjustment|null):void{
		const old=index===0?this.horizontal:this.vertical;if(old===next)return;
		for(const id of this.adjustmentSignals[index])old.disconnect(id);
		const a=next??new GtkAdjustment(),owned=this.owned[index];
		this.owned[index]=next===null;
		if(index===0)this.horizontal=a;else this.vertical=a;
		this.bars?.[index].setAdjustment(a);
		if(this.logical){if(index===0)this.logical.setHadjustment(a);else this.logical.setVadjustment(a);}
		if(owned)old.dispose();this.bindAdjustment(index);this.requisition();this.sync();
	}
	setHadjustment(a:GtkAdjustment|null):void{this.replaceAdjustment(0,a);}
	setVadjustment(a:GtkAdjustment|null):void{this.replaceAdjustment(1,a);}
	getHscrollbar():GtkScrollbar|undefined{return this.bars?.[0];}
	getVscrollbar():GtkScrollbar|undefined{return this.bars?.[1];}
	private attachScrollable(child:GtkWidget&GtkScrollable):void{
		this.logical=child;this.previousDisplay=this.element.style.display;this.childGridArea=child.element.style.gridArea;
		child.setHadjustment(this.horizontal);child.setVadjustment(this.vertical);
		this.bars=[new GtkScrollbar('horizontal',this.horizontal),new GtkScrollbar('vertical',this.vertical)];
		for(const bar of this.bars){bar.element.tabIndex=-1;this.element.append(bar.element);}
		this.element.style.display='grid';child.element.style.gridArea='content';
		this.policy();
	}
	private detachScrollable():void{
		if(!this.logical)return;
		const child=this.logical;this.logical=undefined;
		child.element.style.gridArea=this.childGridArea;child.setHadjustment(null);child.setVadjustment(null);
		for(const bar of this.bars??[])bar.destroy();this.bars=undefined;
		Object.assign(this.element.style,{display:this.previousDisplay,gridTemplateAreas:'',gridTemplateColumns:'',gridTemplateRows:'',columnGap:'',rowGap:''});
		this.policy();
	}
	// gtkscrolledwindow.c:update_scrollbar_positions sets classes on its
	// internal ranges, not a property on standalone GtkScrollbar.
	private updateScrollbarPositions():void{
		if(!this.bars)return;
		const rtl=getComputedStyle(this.element).direction==='rtl';
		for(const [i,bar] of this.bars.entries()){
			const side=scrollbarPlacementSide(i===0?'horizontal':'vertical',this.getPlacement(),rtl);
			for(const c of ['left','right','top','bottom'])bar.element.classList.toggle(c,c===side);
		}
	}
	private scrollbarSpacing():number{
		const value=parseFloat(getComputedStyle(this.element).getPropertyValue('--vgtk-scrolledwindow-scrollbar-spacing'));
		return Number.isFinite(value)?Math.max(0,Math.trunc(value)):3;
	}
	private logicalLayout():void{
		if(!this.logical||!this.bars)return;
		this.updateScrollbarPositions();
		const overlay=this.getProperty<boolean>('overlay-scrolling'),placement=this.getPlacement();
		const visible=this.bars.map((bar,i)=>{
			const policy=this.getProperty<string>(i===0?'hscrollbar-policy':'vscrollbar-policy'),a=bar.getAdjustment();
			const show=policy==='always'||policy==='automatic'&&a.getProperty<number>('upper')-a.getProperty<number>('lower')>a.getProperty<number>('page-size');
			bar.setVisible(show);bar.element.classList.toggle('overlay-indicator',overlay);return show;
		});
		const left=placement.endsWith('-right'),top=placement.startsWith('bottom-');
		const v=visible[1]&&!overlay,h=visible[0]&&!overlay;
		const content=v?(left?'vbar content':'content vbar'):'content';
		const horizontal=v?(left?'. hbar':'hbar .'):'hbar';
		Object.assign(this.element.style,{gridTemplateAreas:(h?(top?[horizontal,content]:[content,horizontal]):[content]).map(row=>JSON.stringify(row)).join(' '),gridTemplateColumns:v?(left?'max-content minmax(0,1fr)':'minmax(0,1fr) max-content'):'minmax(0,1fr)',gridTemplateRows:h?(top?'max-content minmax(0,1fr)':'minmax(0,1fr) max-content'):'minmax(0,1fr)',columnGap:v?this.scrollbarSpacing()+'px':'0px',rowGap:h?this.scrollbarSpacing()+'px':'0px'});
		Object.assign(this.bars[0].element.style,{gridArea:overlay?'content':'hbar',alignSelf:overlay?(top?'start':'end'):'stretch',justifySelf:'stretch',zIndex:overlay?'1':''});
		Object.assign(this.bars[1].element.style,{gridArea:overlay?'content':'vbar',justifySelf:overlay?(left?'start':'end'):'stretch',alignSelf:'stretch',zIndex:overlay?'1':''});
	}
	private policy(): void {
		const enabled=!this.logical&&this.getProperty<boolean>('overlay-scrolling');
		if(enabled&&!this.indicators.length)this.indicators=[new OverlayScrollbar(this.element,false),new OverlayScrollbar(this.element,true)];
		if(!enabled&&this.indicators.length){for(const indicator of this.indicators)indicator.dispose();this.indicators=[];}
		if(this.logical){this.element.style.scrollbarWidth='none';this.element.style.overflow='hidden';return;}
		this.element.style.scrollbarWidth=this.getProperty('overlay-scrolling')?'none':'';
		this.element.style.overflowX = overflow[this.getProperty<string>('hscrollbar-policy')] ?? 'auto';
		this.element.style.overflowY = overflow[this.getProperty<string>('vscrollbar-policy')] ?? 'auto';
	}
	private requisition():void{
		if(this.layoutBusy)return;this.layoutBusy=true;
		try{
		this.logicalLayout();
		const child=this.getChild();
		const request=(axis:'width'|'height')=>{
			const policy=this.getProperty<string>(axis==='width'?'hscrollbar-policy':'vscrollbar-policy');
			const propagate=this.getProperty<boolean>('propagate-natural-'+axis);
			const size=child?.getProperty('visible')&&(policy==='never'||propagate)?(axis==='width'?child.getPreferredWidth():child.getPreferredHeight()):{minimum:0,natural:0};
			const r=scrollChildRequest(size,policy,propagate,this.getProperty('min-content-'+axis),this.getProperty('max-content-'+axis));
			const bar=this.bars?.[axis==='width'?1:0],along=this.bars?.[axis==='width'?0:1];
			const measure=(b:GtkScrollbar|undefined,policy:string)=>b&&['always','automatic'].includes(policy)?(axis==='width'?b.getPreferredWidth():b.getPreferredHeight()).minimum:0;
			const cross=measure(bar,this.getProperty(axis==='width'?'vscrollbar-policy':'hscrollbar-policy')),long=measure(along,policy),overlay=this.getProperty<boolean>('overlay-scrolling');
			// Upstream uses each potentially visible scrollbar's minimum,
			// even when the automatic policy currently hides it.
			const crossExtra=!overlay&&cross?cross+this.scrollbarSpacing():0;
			const longMinimum=long?long+(!overlay?cross:0):0;
			const explicit=Math.max(0,this.getProperty<number>(axis+'-request'));
			const minimum=Math.max(explicit,r.minimum+crossExtra,longMinimum);
			return {minimum,natural:Math.max(minimum,r.natural+crossExtra,longMinimum)};
		};
		const w=request('width'),h=request('height');
		this.element.style.containIntrinsicSize=w.natural+'px '+h.natural+'px';
		this.element.style.minWidth=w.minimum+'px';this.element.style.minHeight=h.minimum+'px';
		}finally{this.layoutBusy=false;}
	}
	override getPreferredWidth():RequestedSize{this.requisition();return super.getPreferredWidth();}
	override getPreferredHeight():RequestedSize{this.requisition();return super.getPreferredHeight();}
	private sync(): void {
		if(this.logical)return;
		this.syncing = true;
		try {
			for (const [index,[adjustment, total, page, value]] of ([
				[this.horizontal, this.element.scrollWidth, this.element.clientWidth, this.element.scrollLeft],
				[this.vertical, this.element.scrollHeight, this.element.clientHeight, this.element.scrollTop],
			 ] as const).entries()) {
				if(!this.getChild()&&!this.owned[index])continue;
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
	protected override propertyChanged(name: string, value: unknown): void { super.propertyChanged(name, value); if(name==='shadow-type'){this.updateShadow();this.queueResize();} if (name.endsWith('scrollbar-policy')||name==='overlay-scrolling'||name==='window-placement'){this.policy();if(this.indicators)this.sync();} if(this.observer && (/scrollbar-policy$|^(propagate-natural-|min-content-|max-content-)|-request$|^(window-placement|overlay-scrolling)$/.test(name))){this.requisition();this.queueResize();} }
	override add(child: GtkWidget): void { super.add(child);if(isScrollable(child))this.attachScrollable(child);if(child.element.classList.contains('g-list')){child.element.style.minHeight='100%';child.element.style.minWidth='100%';} this.observer.observe(child.element); this.requisition(); this.sync(); }
	override remove(child: GtkWidget): void { this.observer.unobserve(child.element);if(this.logical===child)this.detachScrollable(); super.remove(child); this.requisition(); this.sync(); }
	getHadjustment(): GtkAdjustment { return this.horizontal; }
	getVadjustment(): GtkAdjustment { return this.vertical; }
	override dispose(): void { this.observer.disconnect();this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.themeChanged);this.detachScrollable();for(const indicator of this.indicators)indicator.dispose();for(const [i,a] of [this.horizontal,this.vertical].entries()){for(const id of this.adjustmentSignals[i])a.disconnect(id);if(this.owned[i])a.dispose();}super.dispose(); }
}
