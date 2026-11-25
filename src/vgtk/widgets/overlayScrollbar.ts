// GTK gtkscrolledwindow.c overlay indicator lifetime and range allocation.
// The actual GTK CSS slider/trough nodes supply their own size and paint.
// Browser scrolling supplies the adjustment, not a second scroll model.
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
		this.bar.className='g-scrollbar overlay-indicator '+(vertical?'vertical right':'horizontal bottom');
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
	private crossSize():number{
		const style=getComputedStyle(this.slider);
		const size=(property:string)=>parseFloat(style.getPropertyValue(property))||0;
		const sides=this.vertical?['left','right']:['top','bottom'];
		return Math.ceil(size(this.vertical?'min-width':'min-height')+sides.reduce((n,side)=>n+size('border-'+side+'-width')+size('margin-'+side)+size('padding-'+side),0));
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
		const style=getComputedStyle(this.slider);
		const axis=this.vertical?'height':'width';
		const start=parseFloat(style.getPropertyValue(this.vertical?'margin-top':'margin-left'))||0;
		const end=parseFloat(style.getPropertyValue(this.vertical?'margin-bottom':'margin-right'))||0;
		const length=Math.max(0,page-start-end);
		const min=parseFloat(style.getPropertyValue('min-'+axis))||0;
		const thumb=Math.min(length,Math.max(min,Math.round(length*page/total)));
		this.travel=Math.max(0,length-thumb);
		const value=this.value();
		const pos=Math.round(this.travel*value/this.range);
		const px=(n:number)=>n+'px';
		Object.assign(this.outer.style,this.vertical?{
			left:px(viewport.scrollLeft+viewport.clientWidth-cross),top:px(viewport.scrollTop),width:px(cross),height:px(page),
		}:{
			left:px(viewport.scrollLeft),top:px(viewport.scrollTop+viewport.clientHeight-cross),width:px(page),height:px(cross),
		});
		Object.assign(this.slider.style,this.vertical?{left:'0',top:px(pos),width:'100%',height:px(thumb)}:{left:px(pos),top:'0',width:px(thumb),height:'100%'});
		if(value!==this.last){if(this.last!==-1)this.reveal();this.last=value;}
	}
	dispose():void{clearTimeout(this.fade);this.abort.abort();this.outer.remove();}
}
