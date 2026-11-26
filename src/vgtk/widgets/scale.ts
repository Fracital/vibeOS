// GTK gtk/gtkscale.c and gtk/gtkrange.c: CSS gadget requisitions and
// integer range/value allocations. The native range input remains the
// keyboard/input bridge; its UA intrinsic dimensions are not requisitions.
import { GtkWidget } from './widget';
import type { WidgetProperties } from './widget';
import {GtkSettings} from './settings';
import {measurePangoText,paintPangoText,clearPangoText} from '../theme/paintText';

type Axis='width'|'height';
type Size={width:number;height:number};
type Rect=Size&{x:number;y:number};
const px=(s:CSSStyleDeclaration,key:string)=>parseFloat(s.getPropertyValue(key))||0;
function gadgetAxis(node:HTMLElement,axis:Axis){
	const s=getComputedStyle(node),[a,b]=axis==='width'?['left','right']:['top','bottom'];
	const leading=px(s,'margin-'+a)+px(s,'border-'+a+'-width')+px(s,'padding-'+a);
	const trailing=px(s,'margin-'+b)+px(s,'border-'+b+'-width')+px(s,'padding-'+b);
	return {minimum:Math.max(0,Math.ceil(px(s,'min-'+axis)+leading+trailing)),leading,trailing};
}
const set=(node:HTMLElement,key:'left'|'top'|'width'|'height',value:string)=>{if(node.style[key]!==value)node.style[key]=value;};
function allocate(node:HTMLElement,rect:Rect){
	const w=gadgetAxis(node,'width'),h=gadgetAxis(node,'height');
	set(node,'left',rect.x+'px');set(node,'top',rect.y+'px');
	set(node,'width',Math.max(0,rect.width-w.leading-w.trailing)+'px');
	set(node,'height',Math.max(0,rect.height-h.leading-h.trailing)+'px');
}
export function scaleRangeAllocation(available:Size,minimum:Size,value:Size,position:string,vertical:boolean):Rect{
	// gtk_range_allocate + clamp_dimensions: the range grows along its
	// axis; extra cross-axis space is divided into integer borders.
	const axis=(space:number,size:number,leading:number,trailing:number,cross:boolean)=>{
		const extra=space-leading-trailing-size;
		if(extra>0){
			if(cross){leading+=Math.trunc(extra/2);trailing+=extra-Math.trunc(extra/2);}
			else size+=extra;
		}
		if(size>space)return {offset:0,size:space};
		const shortage=size+leading+trailing-space;
		if(shortage>0)leading-=Math.trunc(shortage/2);
		return {offset:leading,size};
	};
	const x=axis(available.width,minimum.width,position==='left'?value.width:0,position==='right'?value.width:0,vertical);
	const y=axis(available.height,minimum.height,position==='top'?value.height:0,position==='bottom'?value.height:0,!vertical);
	return {x:x.offset,y:y.offset,width:x.size,height:y.size};
}

// gtk_range_coord_to_value uses the trough content box and the slider's
// margin box, not the visually overhanging CSS border box.
export function scaleCoordValue(coord:number,start:number,length:number,slider:number,min:number,max:number,inverted=false):number{
	const fraction=length===slider?1:Math.max(0,coord-start)/(length-slider);
	return min+(inverted?1-fraction:fraction)*(max-min);
}
export function scaleTroughAction(button:number,shift:boolean,primaryWarps:boolean,touch=false):'warp'|'page'|'none'{
	if(touch||button===0&&(primaryWarps!==shift)||button===1&&!primaryWarps)return 'warp';
	if(button===0||button===1)return 'page';
	return 'none';
}

type AutoMode='start'|'end'|'step-forward'|'step-backward'|'page-forward'|'page-backward';
// GtkRange autoscroll_cb: one twentieth of the increment per frame;
// perpendicular distance accelerates trough autoscroll after 20px.
export function scaleAutoscrollIncrement(step:number,page:number,mode:AutoMode,distance:number):number{
	const t=Math.max(0,Math.min(200,Math.abs(distance)-20))/100;
	const amount=mode==='start'||mode==='end'?(1-t)*step+t*page:mode.startsWith('page')?page:step;
	return (mode==='start'||mode.endsWith('backward')?-amount:amount)/20;
}

// GTK update_autoscroll_mode: edge coordinates are relative to the
// widget allocation, not to the smaller trough content box.
export function scaleEdgeAutoscroll(position:number,size:number,inverted:boolean):AutoMode|undefined{
	if(position<15)return inverted?'step-forward':'step-backward';
	if(position>size-15)return inverted?'step-backward':'step-forward';
	return undefined;
}
export function scaleFineTuneFactor(trough:number,span:number):number{
	const zoom=Math.min(1,trough/span);
	return zoom===1?.25:zoom;
}

export class GtkScale extends GtkWidget {
	readonly input: HTMLInputElement;
	readonly contents:HTMLElement;
	readonly trough:HTMLElement;
	readonly slider:HTMLElement;
	private readonly hit:HTMLElement;
	private readonly highlight:HTMLElement;
	private readonly sizer:HTMLElement;
	private readonly valueLabel: HTMLElement;
	private readonly observer:ResizeObserver;
	private drag?:{id:number;start:number;sliderStart:number;zoom:boolean;inDrag:boolean};
	private longPress?:{timer:ReturnType<typeof setTimeout>;x:number;y:number;coord:number;threshold:number};
	private pointerId?:number;
	private grabListeners?:AbortController;
	private grabButton=0;
	private pageTimer?:ReturnType<typeof setTimeout>;
	private pageDirection=0;
	private autoScroll?:{mode:AutoMode;originCross:number;distance:number};
	private autoFrame?:number;
	private readonly themeChanged=()=>this.layout();
	constructor(properties: WidgetProperties = {}) {
		super({ orientation: 'horizontal', min: 0, max: 100, step: 1, value: 0, 'draw-value': true, 'value-pos':'top', digits:1, ...properties }, 'scale');
		Object.assign(this.element.style,{position:'relative',display:'block'});
		const gadget=(name:string)=>{const node=document.createElement('div');node.className='g-'+name;Object.assign(node.style,{position:'absolute',boxSizing:'content-box',pointerEvents:'none'});return node;};
		this.sizer=document.createElement('div');this.sizer.setAttribute('aria-hidden','true');this.sizer.style.visibility='hidden';
		this.contents=gadget('contents');this.trough=gadget('trough');this.slider=gadget('slider');this.highlight=gadget('highlight');
		this.trough.append(this.highlight,this.slider);this.contents.append(this.trough);
		this.input = document.createElement('input');
		this.input.type = 'range';
		this.input.className = 'vgtk-scale-input';
		Object.assign(this.input.style,{position:'absolute',opacity:'0',pointerEvents:'none',touchAction:'none',boxSizing:'border-box',padding:'0',margin:'0',border:'0',minWidth:'0',minHeight:'0',inset:'0'});
		this.hit=document.createElement('div');
		this.hit.setAttribute('aria-hidden','true');
		Object.assign(this.hit.style,{position:'absolute',pointerEvents:'auto',touchAction:'none',boxSizing:'border-box'});
		this.contents.append(this.input,this.hit);
		this.valueLabel = document.createElement('span');
		this.valueLabel.className = 'g-value';
		Object.assign(this.valueLabel.style,{position:'absolute',boxSizing:'content-box',whiteSpace:'nowrap',pointerEvents:'none'});
		this.element.append(this.sizer,this.contents,this.valueLabel);
		this.observer=new ResizeObserver(this.themeChanged);this.observer.observe(this.element);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.themeChanged);
		this.listen('input', () => {if(this.pointerId===undefined)this.setValue(this.input.valueAsNumber);else this.input.value=String(this.getValue());}, this.input);
		this.listen('contextmenu',e=>{e.preventDefault();e.stopPropagation();},this.contents);
		this.listen('pointerdown',e=>this.press(e as PointerEvent),this.contents);
		this.listen('lostpointercapture',e=>{
			const p=e as PointerEvent;
			// Capture can be lost during a held gesture, including when
			// fine-tune reallocates the hit box. The document grab remains
			// active until the actual button release or cancellation.
			const mask=this.grabButton===0?1:this.grabButton===1?4:2;
			if(p.pointerId===this.pointerId&&!(p.buttons&mask))this.release();
		},this.contents);
		this.listen('keydown',e=>this.key(e as KeyboardEvent),this.input);
		this.update();
	}
	private get vertical():boolean{return this.getProperty('orientation')==='vertical';}
	private get inverted():boolean{return !this.vertical&&getComputedStyle(this.element).direction==='rtl';}
	private coordinate(e:PointerEvent):number{return this.vertical?e.clientY:e.clientX;}
	private axisGeometry(){
		const vertical=this.vertical,rect=this.trough.getBoundingClientRect(),style=getComputedStyle(this.trough);
		const slider=this.slider.getBoundingClientRect(),sliderStyle=getComputedStyle(this.slider);
		const leading=vertical?'top':'left',trailing=vertical?'bottom':'right';
		const start=(vertical?rect.top:rect.left)+px(style,'border-'+leading+'-width')+px(style,'padding-'+leading);
		const length=(vertical?rect.height:rect.width)-px(style,'border-'+leading+'-width')-px(style,'padding-'+leading)-px(style,'border-'+trailing+'-width')-px(style,'padding-'+trailing);
		return {start,length:Math.max(0,length),sliderStart:(vertical?slider.top:slider.left)-px(sliderStyle,'margin-'+leading),sliderLength:(vertical?slider.height:slider.width)+px(sliderStyle,'margin-'+leading)+px(sliderStyle,'margin-'+trailing)};
	}
	private coordValue(coord:number):number{
		const g=this.axisGeometry();
		return scaleCoordValue(coord,g.start,g.length,g.sliderLength,this.getProperty<number>('min'),this.getProperty<number>('max'),this.inverted);
	}
	private changeValue(value:number):void{
		const min=this.getProperty<number>('min'),max=this.getProperty<number>('max');
		value=Math.max(min,Math.min(max,value));
		const digits=this.getProperty('draw-value')?Math.max(0,Math.min(64,this.getProperty<number>('digits'))):-1;
		if(digits>=0){const power=10**digits;value=Math.floor(value*power+0.5)/power;}
		this.setValue(value);
	}
	private increment(page:boolean):number{
		return page?(this.getProperty<number|undefined>('page-increment')??10*this.getProperty<number>('step')):this.getProperty<number>('step');
	}
	private page():void{this.changeValue(this.getValue()+this.pageDirection*this.increment(true));}
	private crossCoordinate(e:PointerEvent):number{return this.vertical?e.clientX:e.clientY;}
	private startAutoscroll(mode:AutoMode,originCross:number):void{
		this.stopAutoscroll();
		this.autoScroll={mode,originCross,distance:0};
		const tick=()=>{
			const a=this.autoScroll;if(!a||this.pointerId===undefined)return;
			this.changeValue(this.getValue()+scaleAutoscrollIncrement(this.increment(false),this.increment(true),a.mode,a.distance));
			if(this.autoScroll===a)this.autoFrame=requestAnimationFrame(tick);
		};
		this.autoFrame=requestAnimationFrame(tick);
	}
	private stopAutoscroll():void{
		if(this.autoFrame!==undefined)cancelAnimationFrame(this.autoFrame);
		this.autoFrame=undefined;this.autoScroll=undefined;
	}
	private settingNumber(name:string):number{
		const scoped=getComputedStyle(this.element).getPropertyValue('--vgtk-'+name.slice(4)).trim();
		return scoped&&Number.isFinite(Number(scoped))?Number(scoped):GtkSettings.getDefault().getProperty<number>(name);
	}
	private cancelLongPress():void{
		if(this.longPress)clearTimeout(this.longPress.timer);
		this.longPress=undefined;
	}
	private setZoom(zoom:boolean):void{
		if(this.drag)this.drag.zoom=zoom;
		this.element.classList.toggle('fine-tune',zoom);
		this.layout();
	}
	private armLongPress(e:PointerEvent):void{
		if(e.button!==0&&e.pointerType!=='touch')return;
		const threshold=Math.max(1,this.settingNumber('gtk-dnd-drag-threshold'));
		const timer=setTimeout(()=>{
			const press=this.longPress,d=this.drag;this.longPress=undefined;
			if(!press||!d||d.zoom)return;
			// update_initial_slider_position uses the latest gesture point.
			d.sliderStart=this.axisGeometry().sliderStart;d.start=press.coord;
			this.setZoom(true);
		},2*Math.max(0,this.settingNumber('gtk-long-press-time')));
		this.longPress={timer,x:e.clientX,y:e.clientY,coord:this.coordinate(e),threshold};
	}
	private press(e:PointerEvent):void{
		if(!this.getProperty('sensitive')||this.pointerId!==undefined||e.button>2)return;
		const thumb=this.slider.getBoundingClientRect(),g=this.axisGeometry(),coord=this.coordinate(e);
		const onThumb=e.clientX>=thumb.left&&e.clientX<thumb.right&&e.clientY>=thumb.top&&e.clientY<thumb.bottom;
		const scoped=getComputedStyle(this.element).getPropertyValue('--vgtk-primary-button-warps-slider').trim();
		const primaryWarps=scoped?scoped==='1':GtkSettings.getDefault().getProperty<boolean>('gtk-primary-button-warps-slider');
		const trough=this.trough.getBoundingClientRect();
		if(!onThumb&&(e.clientX<Math.min(thumb.left,trough.left)||e.clientX>=Math.max(thumb.right,trough.right)||e.clientY<Math.min(thumb.top,trough.top)||e.clientY>=Math.max(thumb.bottom,trough.bottom))) {e.preventDefault();return;}
		if(onThumb&&e.button===2){e.preventDefault();this.grabFocus();this.emit('popup-menu');return;}
		const action=onThumb?'drag':e.button===2?'auto':scaleTroughAction(e.button,e.shiftKey,primaryWarps,e.pointerType==='touch');
		if(action==='none')return;
		e.preventDefault();this.input.focus({preventScroll:true});
		this.pointerId=e.pointerId;this.grabButton=e.button;this.element.classList.add('dragging');
		this.grabListeners=new AbortController();
		const options={capture:true,signal:this.grabListeners.signal};
		const doc=this.element.ownerDocument;
		doc.addEventListener('pointermove',p=>this.move(p),options);
		for(const type of ['pointerup','pointercancel'] as const)doc.addEventListener(type,p=>{if(p.pointerId===this.pointerId)this.release();},options);
		doc.defaultView?.addEventListener('blur',()=>this.release(),options);
		try{this.hit.setPointerCapture(e.pointerId);}catch{/* synthetic events have no active pointer */}
		if(action==='auto'){
			this.startAutoscroll(this.coordValue(coord)>this.getValue()?'end':'start',this.crossCoordinate(e));return;
		}
		if(action==='page'){
			this.pageDirection=this.coordValue(coord)>this.getValue()?1:-1;
			this.page();
			const repeat=()=>{if(this.pointerId===undefined)return;this.page();this.pageTimer=setTimeout(repeat,250);};
			this.pageTimer=setTimeout(()=>{this.pageTimer=setTimeout(repeat,250);},500);
			return;
		}
		let sliderStart=g.sliderStart;
		if(action==='warp'){
			const value=(this.coordValue(coord)+this.coordValue(coord-g.sliderLength))/2;
			const min=this.getProperty<number>('min'),max=this.getProperty<number>('max');
			let ratio=max===min?0:(value-min)/(max-min);
			if(this.inverted)ratio=1-ratio;
			ratio=Math.max(0,Math.min(1,ratio));
			sliderStart=g.start+Math.floor(g.length*ratio)-Math.floor(g.sliderLength/2);
		}
		this.drag={id:e.pointerId,start:coord,sliderStart,zoom:false,inDrag:false};
		if(onThumb&&e.shiftKey)this.setZoom(true);
		if(action==='warp')this.changeValue(this.coordValue(sliderStart));
		this.armLongPress(e);
	}
	private move(e:PointerEvent):void{
		if(e.pointerId===this.pointerId&&e.isTrusted&&!e.buttons&&e.pointerType!=='touch'){this.release();return;}
		if(this.autoScroll&&this.pointerId===e.pointerId&&(this.autoScroll.mode==='start'||this.autoScroll.mode==='end')){e.preventDefault();this.autoScroll.distance=this.crossCoordinate(e)-this.autoScroll.originCross;return;}
		const d=this.drag;if(!d||d.id!==e.pointerId)return;
		e.preventDefault();
		const coord=this.coordinate(e),press=this.longPress;
		if(press){
			if(Math.abs(e.clientX-press.x)>press.threshold||Math.abs(e.clientY-press.y)>press.threshold)this.cancelLongPress();
			else press.coord=coord;
		}
		d.inDrag=true;
		const rect=this.element.getBoundingClientRect();
		const mode=d.zoom?scaleEdgeAutoscroll(coord-(this.vertical?rect.top:rect.left),this.vertical?rect.height:rect.width,this.inverted):undefined;
		if(mode!==this.autoScroll?.mode){
			if(mode)this.startAutoscroll(mode,this.crossCoordinate(e));else this.stopAutoscroll();
		}
		if(mode)return;
		const t=this.trough.getBoundingClientRect(),style=getComputedStyle(this.trough);
		const trough=this.vertical?t.height+px(style,'margin-top')+px(style,'margin-bottom'):t.width+px(style,'margin-left')+px(style,'margin-right');
		const zoom=d.zoom?scaleFineTuneFactor(trough,this.getProperty<number>('max')-this.getProperty<number>('min')):1;
		this.changeValue(this.coordValue(d.sliderStart+zoom*(coord-d.start)));
	}
	private release():void{
		const id=this.pointerId;this.pointerId=undefined;this.grabListeners?.abort();this.grabListeners=undefined;this.drag=undefined;this.cancelLongPress();this.stopAutoscroll();this.element.classList.remove('dragging');if(this.element.classList.contains('fine-tune'))this.setZoom(false);
		if(this.pageTimer!==undefined){clearTimeout(this.pageTimer);this.pageTimer=undefined;}
		if(id!==undefined&&this.hit.hasPointerCapture(id))this.hit.releasePointerCapture(id);
	}
	private key(e:KeyboardEvent):void{
		if(e.key==='Escape'&&this.pointerId!==undefined){this.release();e.preventDefault();return;}
		if(e.key==='Shift'&&this.drag?.inDrag){
			// gtk_range_key_press retains the initial coordinate delta while
			// replacing the initial slider margin-box position.
			const d=this.drag,delta=d.start-d.sliderStart;
			d.sliderStart=this.axisGeometry().sliderStart;d.start=d.sliderStart+delta;
			this.setZoom(!d.zoom);e.preventDefault();return;
		}
		let delta:number|undefined;
		switch(e.key){
			case 'Home':this.changeValue(this.getProperty<number>('min'));break;
			case 'End':this.changeValue(this.getProperty<number>('max'));break;
			case 'ArrowLeft':case 'ArrowUp':delta=-this.increment(e.ctrlKey);break;
			case 'ArrowRight':case 'ArrowDown':delta=this.increment(e.ctrlKey);break;
			case '+':this.changeValue(this.getValue()+this.increment(e.ctrlKey));break;
			case '-':this.changeValue(this.getValue()-this.increment(e.ctrlKey));break;
			case 'PageUp':delta=-this.increment(true);break;
			case 'PageDown':delta=this.increment(true);break;
			default:return;
		}
		if(delta!==undefined)this.changeValue(this.getValue()+(this.inverted?-delta:delta));
		e.preventDefault();
	}

	private format(value:number):string{
		const formatted=this.emit('format-value',value);
		return typeof formatted==='string'?formatted:value.toFixed(Math.max(0,Math.min(64,this.getProperty<number>('digits'))));
	}
	private valueRequest():Size{
		if(!this.getProperty('draw-value'))return {width:0,height:0};
		const labels=[this.format(this.getProperty<number>('min')),this.format(this.getProperty<number>('max'))];
		const sizes=labels.map(text=>{
			const pango=measurePangoText(text,{singleParagraph:true,width:-1},this.valueLabel)?.logical;
			if(pango)return pango;
			// Standalone DOM without the guest font service: measure value
			// text only, never the browser range input.
			const clone=this.valueLabel.cloneNode(false) as HTMLElement;clone.textContent=text;
			Object.assign(clone.style,{display:'block',visibility:'hidden',width:'max-content',height:'max-content'});
			this.element.append(clone);const r=clone.getBoundingClientRect();clone.remove();return {width:Math.ceil(r.width),height:Math.ceil(r.height)};
		});
		const w=gadgetAxis(this.valueLabel,'width'),h=gadgetAxis(this.valueLabel,'height');
		return {width:Math.max(w.minimum,...sizes.map(s=>s.width+w.leading+w.trailing)),height:Math.max(h.minimum,...sizes.map(s=>s.height+h.leading+h.trailing))};
	}
	private layout():void{
		if(!this.element.isConnected)return;
		const vertical=this.getProperty('orientation')==='vertical',pos=this.getProperty<string>('value-pos');
		const value=this.valueRequest(),side=pos==='left'||pos==='right';
		const tw=gadgetAxis(this.trough,'width'),th=gadgetAxis(this.trough,'height');
		const cw=gadgetAxis(this.contents,'width'),ch=gadgetAxis(this.contents,'height');
		const sw=gadgetAxis(this.slider,'width'),sh=gadgetAxis(this.slider,'height');
		const hw=gadgetAxis(this.highlight,'width'),hh=gadgetAxis(this.highlight,'height');
		const troughSize={width:Math.max(tw.minimum,Math.max(sw.minimum,hw.minimum)+tw.leading+tw.trailing),height:Math.max(th.minimum,Math.max(sh.minimum,hh.minimum)+th.leading+th.trailing)};
		const trackSize={width:Math.max(cw.minimum,troughSize.width+cw.leading+cw.trailing),height:Math.max(ch.minimum,troughSize.height+ch.leading+ch.trailing)};
		const style=getComputedStyle(this.element),left=px(style,'padding-left'),right=px(style,'padding-right'),top=px(style,'padding-top'),bottom=px(style,'padding-bottom');
		const reqWidth=Math.max(trackSize.width+(side?value.width:0),value.width-left-right);
		const reqHeight=Math.max(trackSize.height+(side?0:value.height),value.height-top-bottom);
		set(this.sizer,'width',Math.max(0,reqWidth)+'px');set(this.sizer,'height',Math.max(0,reqHeight)+'px');
		const r=this.element.getBoundingClientRect(),width=Math.round(r.width-px(style,'border-left-width')-px(style,'border-right-width')),height=Math.round(r.height-px(style,'border-top-width')-px(style,'border-bottom-width'));
		const track=scaleRangeAllocation({width:Math.max(0,width-left-right),height:Math.max(0,height-top-bottom)},trackSize,value,pos,vertical);
		track.x+=left;track.y+=top;allocate(this.contents,track);
		const trackW=Math.max(0,track.width-cw.leading-cw.trailing),trackH=Math.max(0,track.height-ch.leading-ch.trailing);
		allocate(this.trough,{x:0,y:0,width:trackW,height:trackH});
		const innerW=Math.max(0,trackW-tw.leading-tw.trailing),innerH=Math.max(0,trackH-th.leading-th.trailing);
		const min=this.getProperty<number>('min'),max=this.getProperty<number>('max');
		let ratio=max>min?Math.max(0,Math.min(1,(this.getValue()-min)/(max-min))):0;
		if(!vertical&&style.direction==='rtl')ratio=1-ratio;
		const sliderW=Math.min(sw.minimum,innerW),sliderH=Math.min(sh.minimum,innerH);
		// GTK scale's margin-box half extends beyond the trough content.
		const sliderX=vertical?Math.floor((innerW-sliderW)/2):Math.floor(innerW*ratio)-Math.floor(sliderW/2);
		const sliderY=vertical?Math.floor(innerH*ratio)-Math.floor(sliderH/2):Math.floor((innerH-sliderH)/2);
		allocate(this.slider,{x:sliderX,y:sliderY,width:sliderW,height:sliderH});
		const reverse=!vertical&&style.direction==='rtl';
		allocate(this.highlight,{x:reverse?Math.floor(innerW*ratio):0,y:0,width:vertical?innerW:reverse?innerW-Math.floor(innerW*ratio):Math.floor(innerW*ratio),height:vertical?Math.floor(innerH*ratio):innerH});
		// A CSS scale trough may be much thinner than its visible thumb.
		// Keep the native input's hit area at least as large as that thumb.
		const sliderRect=this.slider.getBoundingClientRect();
		const hitW=vertical?Math.max(trackW,Math.ceil(sliderRect.width)):trackW+Math.ceil(sliderRect.width);
		const hitH=vertical?trackH+Math.ceil(sliderRect.height):Math.max(trackH,Math.ceil(sliderRect.height));
		for(const node of [this.input,this.hit]){set(node,'left',Math.floor((trackW-hitW)/2)+'px');set(node,'top',Math.floor((trackH-hitH)/2)+'px');set(node,'width',hitW+'px');set(node,'height',hitH+'px');}
		const clamp=(v:number,max:number)=>Math.max(0,Math.min(Math.max(0,max),v));
		const centerX=track.x+tw.leading+sliderX+Math.floor(sliderW/2),centerY=track.y+th.leading+sliderY+Math.floor(sliderH/2);
		let vx=pos==='left'?0:pos==='right'?width-value.width:vertical?Math.floor((width-value.width)/2):centerX-Math.floor(value.width/2);
		let vy=pos==='top'?0:pos==='bottom'?height-value.height:vertical?centerY-Math.floor(value.height/2):Math.floor((height-value.height)/2);
		allocate(this.valueLabel,{x:clamp(vx,width-value.width),y:clamp(vy,height-value.height),...value});
	}
	private update(): void {
		this.input.min = String(this.getProperty('min'));
		this.input.max = String(this.getProperty('max'));
		this.input.step = String(this.getProperty('step'));
		this.input.value = String(this.getProperty('value'));
		const vertical = this.getProperty('orientation') === 'vertical';
		this.element.classList.toggle('vertical', vertical);this.element.classList.toggle('horizontal',!vertical);
		this.input.style.writingMode = vertical ? 'vertical-lr' : '';
		this.input.disabled=!this.getProperty('sensitive');
		this.valueLabel.hidden = !this.getProperty('draw-value');
		this.valueLabel.style.display=this.valueLabel.hidden?'none':'block';
		const pos=this.getProperty<string>('value-pos');
		this.valueLabel.classList.toggle('top',pos==='top'||pos==='left');this.valueLabel.classList.toggle('bottom',pos==='bottom'||pos==='right');
		clearPangoText(this.valueLabel);this.valueLabel.textContent=this.format(this.getValue());
		paintPangoText(this.valueLabel,{singleParagraph:true,xalign:pos==='left'?1:pos==='right'?0:0.5,yalign:0.5});
		this.layout();
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['orientation', 'min', 'max', 'step', 'value', 'draw-value','digits','value-pos','sensitive'].includes(name)) {this.update();this.queueResize();}
		if(name==='sensitive'&&!value)this.release();
		if (name === 'value') this.emit('value-changed');
	}
	override setProperty(name: string, value: unknown): void {
		if (name === 'value') value = Math.max(this.getProperty<number>('min'), Math.min(this.getProperty<number>('max'), Number(value)));
		super.setProperty(name, value);
	}
	override getPreferredWidth(){this.layout();return super.getPreferredWidth();}
	override getPreferredHeight(){this.layout();return super.getPreferredHeight();}
	override grabFocus():void{this.input.focus({preventScroll:true});}
	override dispose():void{this.release();this.observer.disconnect();this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.themeChanged);clearPangoText(this.valueLabel);super.dispose();}
	setValuePos(position:'left'|'right'|'top'|'bottom'):void{this.setProperty('value-pos',position);}
	refreshValue():void{this.update();}
	setValue(value: number): void { this.setProperty('value', value); }
	getValue(): number { return this.getProperty<number>('value'); }
}
