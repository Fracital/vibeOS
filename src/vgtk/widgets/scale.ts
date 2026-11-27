// GTK gtk/gtkscale.c and gtk/gtkrange.c: CSS gadget requisitions and
// integer range/value allocations. The native range input remains the
// keyboard/input bridge; its UA intrinsic dimensions are not requisitions.
import { GtkWidget } from './widget';
import type { WidgetProperties } from './widget';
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

export class GtkScale extends GtkWidget {
	readonly input: HTMLInputElement;
	readonly contents:HTMLElement;
	readonly trough:HTMLElement;
	readonly slider:HTMLElement;
	private readonly highlight:HTMLElement;
	private readonly sizer:HTMLElement;
	private readonly valueLabel: HTMLElement;
	private readonly observer:ResizeObserver;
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
		Object.assign(this.input.style,{position:'absolute',opacity:'0',pointerEvents:'auto',boxSizing:'border-box',padding:'0',margin:'0',border:'0',minWidth:'0',minHeight:'0',inset:'0'});
		this.contents.append(this.input);
		this.valueLabel = document.createElement('span');
		this.valueLabel.className = 'g-value';
		Object.assign(this.valueLabel.style,{position:'absolute',boxSizing:'content-box',whiteSpace:'nowrap',pointerEvents:'none'});
		this.element.append(this.sizer,this.contents,this.valueLabel);
		this.observer=new ResizeObserver(this.themeChanged);this.observer.observe(this.element);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.themeChanged);
		this.listen('input', () => this.setValue(this.input.valueAsNumber), this.input);
		this.update();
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
		const hitW=vertical?Math.max(trackW,Math.ceil(sliderRect.width)):trackW;
		const hitH=vertical?trackH:Math.max(trackH,Math.ceil(sliderRect.height));
		set(this.input,'left',Math.floor((trackW-hitW)/2)+'px');set(this.input,'top',Math.floor((trackH-hitH)/2)+'px');
		set(this.input,'width',hitW+'px');set(this.input,'height',hitH+'px');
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
		if (name === 'value') this.emit('value-changed');
	}
	override setProperty(name: string, value: unknown): void {
		if (name === 'value') value = Math.max(this.getProperty<number>('min'), Math.min(this.getProperty<number>('max'), Number(value)));
		super.setProperty(name, value);
	}
	override getPreferredWidth(){this.layout();return super.getPreferredWidth();}
	override getPreferredHeight(){this.layout();return super.getPreferredHeight();}
	override grabFocus():void{this.input.focus({preventScroll:true});}
	override dispose():void{this.observer.disconnect();this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.themeChanged);clearPangoText(this.valueLabel);super.dispose();}
	setValuePos(position:'left'|'right'|'top'|'bottom'):void{this.setProperty('value-pos',position);}
	refreshValue():void{this.update();}
	setValue(value: number): void { this.setProperty('value', value); }
	getValue(): number { return this.getProperty<number>('value'); }
}
