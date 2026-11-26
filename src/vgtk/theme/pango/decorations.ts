// Pango 1.56.4 pango-renderer.c: per-line decoration state and
// pangocairo-render.c: error underline polygon. Cairo path coverage is
// supplied by the renderer owner, not reimplemented here.
import type {TextColor,TextRectangle} from '../textRasterizer.js';
import type {PangoLine,PangoRun} from './layout.js';
export type PaintColor=readonly [number,number,number,number];
export type Point=readonly [number,number];
export type FillPath=(paths:readonly (readonly Point[])[],color:PaintColor)=>void;
export function attributeColor(value:string|undefined,alpha:number|undefined,source:TextColor):PaintColor{
 const h=value&&/^#([\da-f]+)$/i.exec(value)?.[1];
 if(value&&(!h||![3,6,9,12].includes(h.length)))throw Error('Unsupported Pango draw color '+value);
 const n=h?h.length/3:0,max=16**n-1;
 const rgb=h?[0,1,2].map(i=>parseInt(h.slice(i*n,(i+1)*n),16)/max):[source.red,source.green,source.blue];
 return [rgb[0],rgb[1],rgb[2],alpha?alpha/65535:value?1:source.alpha];
}
export function rectangle(x:number,y:number,w:number,h:number):Point[]{
 return [[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
}
// All these coordinates are in logical pixels (not fixed device pixels).
export function errorUnderline(x:number,y:number,width:number,height:number):Point[]{
 const square=height/2.5,unit=1.5*square,double=2*unit;
 const count=Math.trunc((width+unit/2)/unit);
 x+=(width-count*unit)/2;
 const bottom=y+height;
 let middle=x+unit,right=x+double,i=0;
 const points:Point[]=[[x-square/2,y+square/2]];
 for(;i<count-2;i+=2){points.push([middle,bottom],[right,y+square]);middle+=double;right+=double;}
 points.push([middle,bottom]);
 if(i+1===count)points.push([middle+square/2,bottom-square/2]);
 else if(i+2===count)points.push([right+square/2,y+square/2],[right,y]);
 let left=middle-unit;
 for(;i>=0;i-=2){points.push([middle,bottom-square],[left,y]);left-=double;middle-=double;}
 return points;
}
type Part='underline'|'overline'|'strike';
type State={kind:string;rect:TextRectangle;count:number;color:PaintColor;value?:string;alpha?:number};
const empty=()=>({x:0,y:0,width:0,height:0});
export class LineDecorations {
 private readonly states:Record<Part,State>;
 private end:number;
 constructor(private readonly line:PangoLine,private readonly x:number,private readonly y:number,private readonly source:TextColor,private readonly fill:FillPath){
  const initial=():State=>({kind:'none',rect:empty(),count:0,color:attributeColor(undefined,undefined,source)});
  this.states={underline:initial(),overline:initial(),strike:initial()};
  this.end=line.logical.x;
 }
 private rect(r:TextRectangle,color:PaintColor){
  if(r.width&&r.height)this.fill([rectangle(this.x+r.x/1024,this.y+r.y/1024,r.width/1024,r.height/1024)],color);
 }
 private flush(part:Part){
  const s=this.states[part],r=s.rect;
  if(s.kind==='none')return;
  if(part==='strike'){
   if(s.count)this.rect({...r,y:Math.trunc(r.y/s.count),height:Math.trunc(r.height/s.count)},s.color);
   r.x+=r.width;r.width=r.y=r.height=0;s.count=0;
  }else if(part==='underline'&&s.kind.startsWith('error')){
   if(r.width&&r.height)this.fill([errorUnderline(this.x+r.x/1024,this.y+r.y/1024,r.width/1024,3*r.height/1024)],s.color);
  }else{
   if(part==='underline'&&s.kind.startsWith('double'))this.rect({...r,y:r.y+2*r.height},s.color);
   this.rect(r,s.color);
  }
  s.kind='none';
 }
 private changed(part:Part,kind:string,value:string|undefined,alpha:number|undefined){
  const s=this.states[part];
  if(s.value!==value||s.alpha!==alpha){
   if(s.kind!=='none'){
    s.rect.width=this.end-s.rect.x;
    this.flush(part);
    s.kind=kind;
    if(part!=='strike'){s.rect.x=this.end;s.rect.width=0;}
   }
   s.value=value;s.alpha=alpha;s.color=attributeColor(value,alpha,this.source);
  }
 }
 prepare(run:PangoRun,runX:number,width:number){
  const a=run.style;
  this.changed('underline',a?.underline??'none',a?.underlineColor??a?.foreground,a?.foregroundAlpha);
  this.changed('strike',a?.strikethrough?'single':'none',a?.strikethroughColor??a?.foreground,a?.foregroundAlpha);
  this.changed('overline',a?.overline??'none',a?.overlineColor??a?.foreground,a?.foregroundAlpha);
  this.end=runX+width;
  if(a?.background)this.rect({x:runX,y:this.line.logical.y,width,height:this.line.logical.height},attributeColor(a.background,a.backgroundAlpha,this.source));
 }
 private add(part:Part,kind:string,r:TextRectangle,count=0){
  const s=this.states[part];
  if(part==='strike'){
   if(s.kind!=='none'){s.rect.width=r.x+r.width-s.rect.x;s.rect.y+=r.y;s.rect.height+=r.height;s.count+=count;}
   else{s.rect=r;s.kind=kind;s.count=count;}
   return;
  }
  if(s.kind===kind&&(part==='overline'||kind.endsWith('-line'))){
   r.y=part==='overline'?Math.min(r.y,s.rect.y):Math.max(r.y,s.rect.y);
   r.height=Math.max(r.height,s.rect.height);s.rect.y=r.y;s.rect.height=r.height;
  }
  if(s.kind===kind&&s.rect.y===r.y&&s.rect.height===r.height)s.rect.width=r.x+r.width-s.rect.x;
  else{this.flush(part);s.kind=kind;s.rect=r;}
 }
 finish(run:PangoRun,runX:number,width:number){
  const a=run.style,ink=run.glyphInk??empty(),base=this.line.baseline-(run.rise??0);
  const dm=run.font.decorationMetrics(),underline=a?.underline??'none';
  if(underline!=='none'){
   this.add('underline',underline,{x:runX+Math.min(ink.x,0),width:Math.max(ink.width,width),
    y:underline==='low'?base+ink.y+ink.height+dm.underlineThickness:base-dm.underlinePosition,height:dm.underlineThickness});
  }
  if(a?.overline==='single')this.add('overline','single',{x:runX+ink.x,width:ink.width,y:base-run.font.context.ascent,height:dm.underlineThickness});
  if(a?.strikethrough){const count=run.glyphs.length;this.add('strike','single',{x:runX+ink.x,width:ink.width,y:(base-dm.strikePosition)*count,height:dm.strikeThickness*count},count);}
  if(underline==='none')this.flush('underline');
  if(a?.overline!=='single')this.flush('overline');
  if(!a?.strikethrough)this.flush('strike');
 }
 done(){this.flush('underline');this.flush('overline');this.flush('strike');}
}
