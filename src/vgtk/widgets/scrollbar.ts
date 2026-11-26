// GTK gtk_range_compute_slider_position: logical adjustment values, not
// DOM scroll offsets. The theme supplies the scrollbar/contents/trough/slider
// gadget sizes, margins, borders and paint.
import {GtkWidget,type WidgetProperties,type Orientation} from './widget';
import {GtkAdjustment} from './adjustment';
import {ScrollbarThumbPaint} from '../theme/scrollbarPaint';

// gtkscrolledwindow.c:update_scrollbar_positions. GTK uses a corner
// for the *content* placement, so the associated scrollbar lies on
// the opposite side. A standalone range has no placement by default.
export type GtkCornerType='top-left'|'top-right'|'bottom-left'|'bottom-right';
export type ScrollbarSide='left'|'right'|'top'|'bottom';
export function scrollbarPlacementSide(orientation:Orientation,placement:GtkCornerType,rtl=false):ScrollbarSide{
	if(orientation==='horizontal')return placement.startsWith('top-')?'bottom':'top';
	return (placement.endsWith('-left')!==rtl)?'right':'left';
}
export function scrollbarAllocation(lower:number,upper:number,page:number,value:number,length:number,minimum:number):{size:number;position:number}{
	const total=Math.max(0,upper-lower),range=Math.max(0,total-page);
	const size=Math.min(length,Math.max(minimum,total>0?Math.floor(length*Math.max(0,page)/total):length));
	const travel=Math.max(0,length-size);
	const position=range>0?Math.min(travel,Math.max(0,Math.trunc(travel*(value-lower)/range))):0;
	return {size,position};
}
const px=(v:number)=>Math.max(0,v)+'px';
function metric(node:HTMLElement,axis:'width'|'height'){
	const style=getComputedStyle(node),[a,b]=axis==='width'?['left','right']:['top','bottom'];
	const read=(name:string)=>parseFloat(style.getPropertyValue(name))||0;
	const margin=read('margin-'+a)+read('margin-'+b);
	const border=read('border-'+a+'-width')+read('border-'+b+'-width');
	const pad=read('padding-'+a)+read('padding-'+b);
	return {minimum:Math.max(0,read('min-'+axis))+margin+border+pad,margin,edge:margin+border+pad,leadingPadding:read('padding-'+a)};
}
export class GtkScrollbar extends GtkWidget {
	readonly contents:HTMLDivElement;
	readonly trough:HTMLDivElement;
	readonly slider:HTMLDivElement;
	private adjustment:GtkAdjustment;
	private ownsAdjustment:boolean;
	private signals:number[]=[];
	private observer:ResizeObserver;
	private drag?:{id:number;at:number;value:number};
	private travel=0;
	private placementSide?:ScrollbarSide;
	private readonly thumbPaint:ScrollbarThumbPaint;
	private readonly themeChanged=()=>this.layout();
	constructor(orientation:Orientation,adjustment?:GtkAdjustment);
	constructor(properties?:WidgetProperties);
	constructor(arg:Orientation|WidgetProperties={},adjustment?:GtkAdjustment){
		const props=typeof arg==='string'?{orientation:arg,adjustment}:arg;
		super({orientation:'vertical',placement:undefined,...props},'scrollbar');
		this.contents=document.createElement('div');this.contents.className='g-contents';
		this.trough=document.createElement('div');this.trough.className='g-trough';
		this.slider=document.createElement('div');this.slider.className='g-slider';
		for(const node of [this.element,this.contents,this.trough])Object.assign(node.style,{display:'flex',position:'relative',boxSizing:'content-box'});
		Object.assign(this.slider.style,{position:'absolute',boxSizing:'content-box',touchAction:'none'});
		this.thumbPaint=new ScrollbarThumbPaint(this.slider);
		this.trough.append(this.slider);this.contents.append(this.trough);this.element.append(this.contents);
		this.element.setAttribute('role','scrollbar');this.element.tabIndex=0;
		const supplied=props.adjustment instanceof GtkAdjustment?props.adjustment:undefined;
		this.adjustment=supplied??new GtkAdjustment();this.ownsAdjustment=!supplied;this.bind();
		super.setProperty('adjustment',this.adjustment);
		this.observer=new ResizeObserver(()=>this.layout());this.observer.observe(this.element);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.themeChanged);
		this.listen('pointerdown',e=>{const event=e as PointerEvent;if(event.button!==0||!this.getProperty('sensitive'))return;
			this.drag={id:event.pointerId,at:this.coordinate(event),value:this.adjustment.getValue()};
			this.slider.setPointerCapture(event.pointerId);this.element.classList.add('dragging');event.preventDefault();event.stopPropagation();
		},this.slider);
		this.listen('pointermove',e=>{const event=e as PointerEvent,d=this.drag;if(!d||d.id!==event.pointerId||!this.travel)return;
			const range=this.adjustment.getProperty<number>('upper')-this.adjustment.getProperty<number>('lower')-this.adjustment.getProperty<number>('page-size');
			this.adjustment.setValue(d.value+(this.coordinate(event)-d.at)*range/this.travel);event.preventDefault();
		},this.slider);
		for(const event of ['pointerup','pointercancel','lostpointercapture'])this.listen(event,()=>{this.drag=undefined;this.element.classList.remove('dragging');},this.slider);
		this.listen('pointerdown',e=>{const event=e as PointerEvent;if(event.target===this.slider||event.button!==0||!this.getProperty('sensitive'))return;
			const rect=this.slider.getBoundingClientRect();this.step(this.coordinate(event)<(this.vertical?rect.top:rect.left)?-1:1,'page-increment');event.preventDefault();
		},this.trough);
		this.listen('keydown',e=>{const event=e as KeyboardEvent;
			if(!this.getProperty('sensitive'))return;
			switch(event.key){
				case 'Home':this.adjustment.setValue(this.adjustment.getProperty('lower'));break;
				case 'End':this.adjustment.setValue(this.adjustment.getProperty('upper'));break;
				case 'PageUp':this.step(-1,'page-increment');break;
				case 'PageDown':this.step(1,'page-increment');break;
				case 'ArrowUp':case 'ArrowLeft':this.step(-1,'step-increment');break;
				case 'ArrowDown':case 'ArrowRight':this.step(1,'step-increment');break;
				default:return;
			}event.preventDefault();
		});
		for(const event of ['pointerenter','pointerleave','pointerdown','pointerup','transitionend'])this.listen(event,()=>this.thumbPaint.schedule(),this.slider);
		this.layout();
	}
	private get vertical():boolean{return this.getProperty('orientation')==='vertical';}
	private coordinate(event:PointerEvent):number{return this.vertical?event.clientY:event.clientX;}
	private step(dir:number,key:string):void{this.adjustment.setValue(this.adjustment.getValue()+dir*this.adjustment.getProperty<number>(key));}
	private bind():void{this.signals=['changed','value-changed'].map(signal=>this.adjustment.connect(signal,()=>this.layout()));}
	private unbind():void{for(const signal of this.signals)this.adjustment.disconnect(signal);if(this.ownsAdjustment)this.adjustment.dispose();}
	getAdjustment():GtkAdjustment{return this.adjustment;}
	/** Logical GtkScrolledWindow content placement for adjustment-backed
	 * clients whose content is painted independently of DOM scrolling. */
	setPlacement(placement?:GtkCornerType):void{
		if(placement!==undefined&&!['top-left','top-right','bottom-left','bottom-right'].includes(placement))throw Error('Invalid GtkScrolledWindow placement');
		this.setProperty('placement',placement);
	}
	getPlacement():GtkCornerType|undefined{return this.getProperty('placement');}
	private applyPlacement():void{
		const placement=this.getPlacement();
		const side=placement?scrollbarPlacementSide(this.vertical?'vertical':'horizontal',placement,getComputedStyle(this.element).direction==='rtl'):undefined;
		if(this.placementSide===side)return;
		if(this.placementSide)this.element.classList.remove(this.placementSide);
		// A placement owner manages the four mutually exclusive GTK
		// classes, not just the newly requested class.
		if(side){this.element.classList.remove('left','right','top','bottom');this.element.classList.add(side);}
		this.placementSide=side;
	}
	setAdjustment(adjustment:GtkAdjustment):void{if(adjustment===this.adjustment)return;this.unbind();this.adjustment=adjustment;this.ownsAdjustment=false;this.bind();super.setProperty('adjustment',adjustment);this.layout();}
	private layout():void{
		if(!this.slider)return;
		const vertical=this.vertical,axis=vertical?'height':'width',cross=vertical?'width':'height';
		this.element.classList.toggle('vertical',vertical);this.element.classList.toggle('horizontal',!vertical);
		this.applyPlacement();
		this.element.setAttribute('aria-orientation',vertical?'vertical':'horizontal');
		this.element.setAttribute('aria-valuemin',String(this.adjustment.getProperty('lower')));
		this.element.setAttribute('aria-valuemax',String(Math.max(this.adjustment.getProperty<number>('lower'),this.adjustment.getProperty<number>('upper')-this.adjustment.getProperty<number>('page-size'))));
		this.element.setAttribute('aria-valuenow',String(this.adjustment.getValue()));
		for(const node of [this.contents,this.trough])Object.assign(node.style,{flex:'1 1 auto',flexDirection:vertical?'column':'row'});
		this.contents.style.minWidth='';this.contents.style.minHeight='';
		const main=metric(this.slider,axis),other=metric(this.slider,cross);
		let minimumCross=other.minimum,minimumMain=main.minimum;
		for(const node of [this.trough,this.contents]){const m=metric(node,cross),a=metric(node,axis);minimumCross=Math.max(m.minimum,minimumCross+m.edge);minimumMain=Math.max(a.minimum,minimumMain+a.edge);}
		const contentsCross=metric(this.contents,cross),contentsMain=metric(this.contents,axis);
		this.contents.style[vertical?'minWidth':'minHeight']=px(minimumCross-contentsCross.edge);
		this.contents.style[vertical?'minHeight':'minWidth']=px(minimumMain-contentsMain.edge);
		const style=getComputedStyle(this.trough);
		const padding=(side:string)=>parseFloat(style.getPropertyValue('padding-'+side))||0;
		const length=Math.max(0,(vertical?this.trough.clientHeight:this.trough.clientWidth)-padding(vertical?'top':'left')-padding(vertical?'bottom':'right'));
		const availCross=Math.max(0,(vertical?this.trough.clientWidth:this.trough.clientHeight)-padding(vertical?'left':'top')-padding(vertical?'right':'bottom'));
		const a=this.adjustment,allocation=scrollbarAllocation(a.getProperty('lower'),a.getProperty('upper'),a.getProperty('page-size'),a.getValue(),length,main.minimum);
		this.travel=length-allocation.size;
		this.slider.style[axis]=px(allocation.size-main.edge);this.slider.style[cross]=px(Math.min(availCross,other.minimum)-other.edge);
		this.slider.style[vertical?'top':'left']=px(padding(vertical?'top':'left')+allocation.position);
		this.slider.style[vertical?'left':'top']=px(padding(vertical?'left':'top')+Math.floor((availCross-other.minimum)/2));
		this.thumbPaint.schedule();
	}
	override getPreferredWidth(){this.layout();return super.getPreferredWidth();}
	override getPreferredHeight(){this.layout();return super.getPreferredHeight();}
	protected override propertyChanged(name:string,value:unknown):void{super.propertyChanged(name,value);if(!this.slider)return;if(name==='adjustment'&&value instanceof GtkAdjustment)this.setAdjustment(value);else if(name==='orientation'||name==='placement'||name.endsWith('-request')){this.layout();this.queueResize();}}
	override dispose():void{this.thumbPaint.dispose();this.observer.disconnect();this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.themeChanged);this.unbind();super.dispose();}
}
