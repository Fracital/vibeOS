// GTK gtkscrolledwindow.c overlay indicator lifetime and range allocation.
// The actual GTK CSS slider/trough nodes supply their own size and paint.
// Browser scrolling supplies the adjustment, not a second scroll model.
import {scrollbarPlacementSide} from './scrollbarPlacement';
const delay=2000,duration=1000;
export class OverlayScrollbar {
	readonly outer:HTMLDivElement;
	readonly bar:HTMLDivElement;
	readonly slider:HTMLDivElement;
	private fade?:ReturnType<typeof setTimeout>;
	private dragging?:{id:number;pointer:number;value:number};
	private range=0;
	private travel=0;
	private active=false;
	private last=-1;
	private readonly abort=new AbortController();
	constructor(private readonly viewport:HTMLElement,private readonly vertical:boolean){
		const doc=viewport.ownerDocument;
		this.outer=doc.createElement('div');
		this.outer.style.cssText='position:absolute;z-index:2;opacity:0;pointer-events:none;transition:opacity '+duration+'ms cubic-bezier(0.215,0.61,0.355,1)';
		this.bar=doc.createElement('div');
		this.bar.className='g-scrollbar overlay-indicator '+(vertical?'vertical':'horizontal')+' '+scrollbarPlacementSide(vertical?'vertical':'horizontal','top-left');
		const contents=doc.createElement('div');
		contents.className='g-contents';
		const trough=doc.createElement('div');
		trough.className='g-trough';
		trough.style.position='relative';
		this.slider=doc.createElement('div');
		this.slider.className='g-slider';
		this.slider.style.position='absolute';
		this.slider.style.boxSizing='border-box';
		trough.append(this.slider);contents.append(trough);this.bar.append(contents);this.outer.append(this.bar);
		for(const node of [this.bar,contents,trough]){
			node.style.width='100%';node.style.height='100%';node.style.boxSizing='border-box';
		}
		viewport.append(this.outer);
		const signal=this.abort.signal;
		this.bar.addEventListener('pointerenter',()=>this.hover(true),{signal});
		this.bar.addEventListener('pointerleave',()=>this.hover(false),{signal});
		this.slider.addEventListener('pointerdown',event=>{
			if(event.button!==0||!this.range||!this.travel)return;
			this.dragging={id:event.pointerId,pointer:this.coordinate(event),value:this.value()};
			this.slider.setPointerCapture(event.pointerId);
			this.bar.classList.add('dragging');this.reveal();
			event.preventDefault();event.stopPropagation();
		},{signal});
		this.slider.addEventListener('pointermove',event=>{
			if(this.dragging?.id!==event.pointerId)return;
			this.setValue(this.dragging.value+(this.coordinate(event)-this.dragging.pointer)*this.range/Math.max(1,this.travel));
			event.preventDefault();
		},{signal});
		for(const name of ['pointerup','pointercancel','lostpointercapture'])this.slider.addEventListener(name,()=>{
			this.dragging=undefined;this.bar.classList.remove('dragging');this.reveal();
		},{signal});
		trough.addEventListener('pointerdown',event=>{
			if(event.button!==0||event.target===this.slider)return;
			const r=this.slider.getBoundingClientRect();
			this.setValue(this.value()+(this.coordinate(event)<(vertical?r.top:r.left)?-1:1)*(vertical?viewport.clientHeight:viewport.clientWidth));
			event.preventDefault();event.stopPropagation();
		},{signal});
	}
	private coordinate(event:PointerEvent):number{return this.vertical?event.clientY:event.clientX;}
	private value():number{return this.vertical?this.viewport.scrollTop:this.viewport.scrollLeft;}
	private setValue(value:number):void{if(this.vertical)this.viewport.scrollTop=value;else this.viewport.scrollLeft=value;}
	private reveal():void{
		if(!this.active)return;
		clearTimeout(this.fade);
		this.outer.style.opacity='1';this.outer.style.pointerEvents='auto';
		if(!this.dragging&&!this.bar.classList.contains('hovering'))this.fade=setTimeout(()=>{
			this.outer.style.opacity='0';this.outer.style.pointerEvents='none';
		},delay);
	}
	private hover(over:boolean):void{
		if(!this.active)return;
		this.bar.classList.toggle('hovering',over);
		this.sync(true);this.reveal();
	}
	// GTK expands an indicator as the pointer approaches it.
	pointer(event:PointerEvent):void{
		if(!this.active||this.dragging)return;
		const r=this.viewport.getBoundingClientRect();
		const near=this.vertical?r.right-event.clientX:r.bottom-event.clientY;
		const was=this.bar.classList.contains('hovering');
		const cross=this.vertical?event.clientY>=r.top&&event.clientY<=r.bottom:event.clientX>=r.left&&event.clientX<=r.right;
		const next=cross&&near>=0&&near<=this.crossSize()+(was?10:5);
		if(next!==was)this.hover(next);
	}
	leave():void{if(!this.dragging)this.hover(false);}
	// GTK measures CSS gadgets by their margin box, not the CSS minimum
	// alone. Keep margin and border/padding separate for DOM allocation.
	private metrics(node:HTMLElement,axis:'width'|'height'):{minimum:number;margin:number;edge:number;leadingPadding:number}{
		const style=getComputedStyle(node);
		const px=(property:string)=>parseFloat(style.getPropertyValue(property))||0;
		const [start,end]=axis==='width'?['left','right']:['top','bottom'];
		const margin=px('margin-'+start)+px('margin-'+end);
		const padding=px('padding-'+start)+px('padding-'+end);
		const border=px('border-'+start+'-width')+px('border-'+end+'-width');
		return {minimum:Math.max(0,px('min-'+axis))+margin+padding+border,margin,edge:margin+padding+border,leadingPadding:px('padding-'+start)};
	}
	private crossSize():number{
		const axis=this.vertical?'width':'height';
		let minimum=this.metrics(this.slider,axis).minimum;
		for(let node=this.slider.parentElement;node&&node!==this.outer;node=node.parentElement){
			const m=this.metrics(node,axis);
			minimum=Math.max(m.minimum,minimum+m.edge);
		}
		return Math.ceil(minimum>0?minimum:8);
	}
	sync(enabled:boolean):void{
		const viewport=this.viewport;
		const page=this.vertical?viewport.clientHeight:viewport.clientWidth;
		const total=this.vertical?viewport.scrollHeight:viewport.scrollWidth;
		this.range=Math.max(0,total-page);
		this.active=enabled&&page>0&&this.range>0;
		this.outer.hidden=!this.active;
		this.outer.style.display=this.active?'':'none';
		if(!this.active){clearTimeout(this.fade);this.outer.style.opacity='0';this.last=-1;return;}
		const cross=Math.max(1,this.crossSize());
		const axis=this.vertical?'height':'width';
		const perpendicular=this.vertical?'width':'height';
		const px=(n:number)=>n+'px';
		Object.assign(this.outer.style,this.vertical?{
			left:px(viewport.scrollLeft+viewport.clientWidth-cross),top:px(viewport.scrollTop),width:px(cross),height:px(page),
		}:{
			left:px(viewport.scrollLeft),top:px(viewport.scrollTop+viewport.clientHeight-cross),width:px(page),height:px(cross),
		});
		const trough=this.slider.parentElement!;
		let length=page,availableCross=cross;
		for(const node of [this.bar,trough.parentElement!,trough]){
			const main=this.metrics(node,axis),other=this.metrics(node,perpendicular);
			node.style[axis]=px(Math.max(0,length-main.margin));
			node.style[perpendicular]=px(Math.max(0,availableCross-other.margin));
			length=Math.max(0,length-main.edge);
			availableCross=Math.max(0,availableCross-other.edge);
		}
		const main=this.metrics(this.slider,axis),other=this.metrics(this.slider,perpendicular);
		const minCross=other.minimum>0?other.minimum:8;
		const minMain=main.minimum>0?main.minimum:24;
		// gtk_range_compute_slider_position truncates the page fraction and
		// adjustment offset to integers, then clamps to the trough allocation.
		const thumb=Math.min(length,Math.max(minMain,Math.floor(length*page/total)));
		this.travel=Math.max(0,length-thumb);
		const value=this.value();
		const pos=Math.max(0,Math.min(this.travel,Math.trunc(this.travel*value/this.range)));
		const along=this.metrics(trough,axis).leadingPadding+pos;
		const across=this.metrics(trough,perpendicular).leadingPadding+Math.floor((availableCross-minCross)/2);
		// Use content-box sizing, so the CSS minimum continues to refer to
		// content; subtract all margin/border/padding from the GTK allocation.
		this.slider.style.boxSizing='content-box';
		this.slider.style[axis]=px(Math.max(0,thumb-main.edge));
		this.slider.style[perpendicular]=px(Math.max(0,minCross-other.edge));
		Object.assign(this.slider.style,this.vertical?{left:px(across),top:px(along)}:{left:px(along),top:px(across)});
		if(value!==this.last){if(this.last!==-1)this.reveal();this.last=value;}
	}
	dispose():void{clearTimeout(this.fade);this.abort.abort();this.outer.remove();}
}
