// xfce4-panel e801d6e2, clock-analog.c, clock-binary.c, clock-lcd.c.
import {GtkWidget,GtkDrawingArea} from '../../../../vgtk/index.ts';
import {ClockMode,type ClockState} from './clock.ts';
import {drawAnalog} from './clock-analog.ts';
import {binaryRects,getRows,getCols} from './clock-binary.ts';
import {lcdGlyphs,lcdRatio,numbers,segmentPoints,clearPoints} from './clock-lcd.ts';

type Graphic=NonNullable<ClockState['graphic']>;
export function graphicSize(mode:ClockMode,state:Graphic,size:number,horizontal:boolean){
	if(mode===ClockMode.Analog)return {width:size,height:size};
	if(mode===ClockMode.Binary){
		const cols=getCols(state.binaryMode,state.seconds),rows=getRows(state.binaryMode,state.seconds);
		return horizontal?{width:Math.ceil(Math.min(Math.trunc(size/rows),16)*cols),height:size}:{width:size,height:Math.ceil(Math.min(Math.trunc(size/cols),16)*rows)};
	}
	const ratio=lcdRatio(state.seconds,state.meridiem);
	return horizontal?{width:Math.ceil(Math.min(size,24)*ratio),height:Math.min(size,24)}:{width:size,height:Math.min(Math.ceil(size/ratio),24)};
}
export class AnalogView extends GtkDrawingArea {
	private state?:Graphic;
	constructor(){
		super({visible:true});
		this.connect('draw',(_,ctx:CanvasRenderingContext2D,width:number,height:number)=>{
			if(this.state)drawAnalog(ctx,width,height,this.state.time,this.state.seconds,this.state.military,getComputedStyle(this.element).color);
		});
	}
	update(state:Graphic){this.state=state;this.queueDraw();}
}
const ns='http://www.w3.org/2000/svg';
let maskCounter=0;
export class SegmentedClockView extends GtkWidget {
	private state?:Graphic;
	private readonly resize:ResizeObserver;
	constructor(private readonly mode:ClockMode){
		super({visible:true},'image');
		this.element.style.position='relative';
		this.resize=new ResizeObserver(()=>this.draw());this.resize.observe(this.element);
	}
	update(state:Graphic){this.state=state;this.draw();}
	private draw(){
		const s=this.state;if(!s)return;
		const width=this.element.clientWidth,height=this.element.clientHeight;
		if(!width||!height)return;
		const svg=document.createElementNS(ns,'svg');
		svg.setAttribute('width',String(width));svg.setAttribute('height',String(height));
		Object.assign(svg.style,{display:'block',position:'absolute',inset:'0',pointerEvents:'none'});
		const rect=(x:number,y:number,w:number,h:number,alpha:number)=>{
			const r=document.createElementNS(ns,'rect');
			for(const [key,value] of Object.entries({x,y,width:w,height:h,fill:'currentColor','fill-opacity':alpha}))r.setAttribute(key,String(value));
			svg.append(r);
		};
		if(this.mode===ClockMode.Binary){
			const css=getComputedStyle(this.element);
			const px=Math.max(parseInt(css.paddingLeft)||0,parseInt(css.paddingRight)||0),py=Math.max(parseInt(css.paddingTop)||0,parseInt(css.paddingBottom)||0);
			for(const r of binaryRects(s.time,s.binaryMode,s.seconds,s.inactive,s.grid,width,height,px,py))rect(r.x,r.y,r.width,r.height,r.alpha);
		}else{
			for(const glyph of lcdGlyphs(s.time,s,width,height)){
				const {x,y,size}=glyph;
				if(glyph.type==='dots'){
					if(!glyph.value&&!glyph.inactive)continue;
					const round=(n:number)=>size>=10?Math.round(n):n;
					for(let i=1;i<3;i++)rect(round(x),round(y+size*.3*i),round(size*.1),round(size*.1),glyph.value?1:.2);
					continue;
				}
				const group=document.createElementNS(ns,'g');
				const mask=document.createElementNS(ns,'mask'),id='lcd-mask-'+(++maskCounter);
				mask.setAttribute('id',id);mask.setAttribute('maskUnits','userSpaceOnUse');mask.setAttribute('x',String(x));mask.setAttribute('y',String(y));mask.setAttribute('width',String(size*.5));mask.setAttribute('height',String(size));
				const maskBg=document.createElementNS(ns,'rect');
				for(const [key,value] of Object.entries({x,y,width:size*.5,height:size,fill:'white'}))maskBg.setAttribute(key,String(value));
				mask.append(maskBg);
				for(let j=0;j<2;j++){
					const line=document.createElementNS(ns,'polyline');
					line.setAttribute('points',clearPoints.map(([px,py])=>(x+(j===0?px:.5-px)*size)+','+(y+py*size)).join(' '));
					line.setAttribute('stroke','black');line.setAttribute('stroke-width',String(Math.max(size*.05,1.5)));line.setAttribute('fill','none');mask.append(line);
				}
				svg.append(mask);group.setAttribute('mask','url(#'+id+')');
				const active=numbers[glyph.value]??[];
				for(const segment of glyph.inactive?numbers[8]:active){
					const polygon=document.createElementNS(ns,'polygon');
					polygon.setAttribute('points',segmentPoints[segment].map(([px,py])=>(x+px*size)+','+(y+py*size)).join(' '));
					polygon.setAttribute('fill','currentColor');polygon.setAttribute('fill-opacity',active.includes(segment)?'1':'.2');group.append(polygon);
				}
				svg.append(group);
			}
		}
		this.element.replaceChildren(svg);
	}
	override dispose(){this.resize.disconnect();super.dispose();}
}
