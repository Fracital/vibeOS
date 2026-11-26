// GTK 3.24 gtkcssimagelinear.c: direction, stop placement and image origin.
// The resulting pattern is sampled by the native-equivalent Pixman walker.
import {linearGradientSource,type GradientStop} from './cairo/cairoLinearGradient';
import type {CompositeSource,SolidRgba} from './cairo/cairoImageComposite';
import type {CoverageBounds} from './cairo/cairoRectangularScanConverter';
import {cssRoundedColor} from './roundedLabelPaint';

export interface GtkLinearStop {readonly color:SolidRgba;readonly position?:{readonly unit:'px'|'%';readonly value:number}}
export interface GtkLinearImage {readonly direction:number|string;readonly stops:readonly GtkLinearStop[];readonly repeating:boolean}
export interface GtkImageRect {readonly x:number;readonly y:number;readonly width:number;readonly height:number}
export function splitCssList(value:string):string[]{
 let depth=0,start=0;const parts:string[]=[];
 for(let i=0;i<value.length;i++){
  const c=value[i];if(c==='(')depth++;else if(c===')')depth--;
  else if(c===','&&depth===0){parts.push(value.slice(start,i).trim());start=i+1;}
  if(depth<0)return [];
 }
 if(depth!==0)return [];
 parts.push(value.slice(start).trim());return parts;
}
function parseColor(value:string):SolidRgba|undefined{
 const rgba=cssRoundedColor(value);if(rgba)return rgba;
 const m=/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value);
 if(m){const s=m[1].length<=4?[...m[1]].map(x=>x+x).join(''):m[1];return [parseInt(s.slice(0,2),16)/255,parseInt(s.slice(2,4),16)/255,parseInt(s.slice(4,6),16)/255,s.length===8?parseInt(s.slice(6,8),16)/255:1];}
 if(value==='transparent')return [0,0,0,0];
}
export function parseGtkLinearImage(value:string):GtkLinearImage|undefined{
 const m=/^(repeating-)?linear-gradient\(([\s\S]*)\)$/.exec(value.trim());if(!m)return;
 const parts=splitCssList(m[2]);if(parts.length<2)return;
 let direction:number|string=180;
 const a=/^(-?(?:\d+(?:\.\d*)?|\.\d+))deg$/.exec(parts[0]);
 if(a){direction=Number(a[1]);parts.shift();}
 else if(/^to (?:top|bottom|left|right)(?: (?:top|bottom|left|right))?$/.test(parts[0])){
  const sides=parts[0].slice(3).split(' ');
  if(sides.length===2&&sides.every(s=>s==='top'||s==='bottom')||sides.length===2&&sides.every(s=>s==='left'||s==='right'))return;
  direction=parts.shift()!;
 }
 const stops:GtkLinearStop[]=[];
 for(const item of parts){
  const stop=/^(rgba?\([^)]*\)|#[0-9a-fA-F]+|transparent)(?:\s+(-?(?:\d+(?:\.\d*)?|\.\d+))(%|px))?$/.exec(item);
  if(!stop)return;
  const color=parseColor(stop[1]);if(!color||color.some(x=>!Number.isFinite(x)||x<0||x>1))return;
  stops.push({color,position:stop[2]===undefined?undefined:{value:Number(stop[2]),unit:stop[3] as 'px'|'%'}});
 }
 if(stops.length<2)return;
 return {direction,stops,repeating:!!m[1]};
}
// gtk_css_image_linear_compute_start_point.
export function gtkLinearVector(direction:GtkLinearImage['direction'],width:number,height:number):readonly [number,number]{
 let angle:number;
 if(typeof direction==='number')angle=direction;
 else if(direction==='to top')angle=0;
 else if(direction==='to right')angle=90;
 else if(direction==='to bottom')angle=180;
 else if(direction==='to left')angle=270;
 else angle=180*Math.atan2(direction.includes('top')?-width:width,direction.includes('left')?-height:height)/Math.PI+90;
 angle%=360;if(angle<0)angle+=360;
 if(angle===0)return [0,-height];if(angle===90)return [width,0];if(angle===180)return [0,height];if(angle===270)return [-width,0];
 const p=Math.tan(angle*Math.PI/180),slope=-1/p;
 if(angle>180)width=-width;if(angle<90||angle>270)height=-height;
 const c=height-p*width,x=c/(slope-p);return [x,p*x+c];
}
export function gtkLinearImageSource(image:GtkLinearImage,rect:GtkImageRect,scale:number,bounds:CoverageBounds):CompositeSource{
 const [x,y]=gtkLinearVector(image.direction,rect.width,rect.height),length=Math.sqrt(x*x+y*y);
 if(!Number.isFinite(length)||length<=0||scale<=0||image.stops.length<2)throw Error('Invalid GTK linear image');
 const pos=(s:GtkLinearStop)=>s.position===undefined?undefined:s.position.unit==='px'?s.position.value/length:s.position.value/100;
 const n=image.stops.length;
 const start=image.repeating?pos(image.stops[0])??0:0;
 const end=image.repeating?Math.max(start,...image.stops.map(s=>pos(s)??start),pos(image.stops[n-1])??1):1;
 if(end===start)throw Error('Degenerate repeating GTK gradient');
 const stops:GradientStop[]=[];let offset=start,last=-1;
 for(let i=0;i<n;i++){
  const p=pos(image.stops[i])??(i===0?0:i===n-1?1:undefined);if(p===undefined)continue;
  const next=Math.max(p,offset),step=(next-offset)/(i-last);
  for(last++;last<=i;last++){offset+=step;stops.push({offset:(offset-start)/(end-start),rgba:image.stops[last].color});}
  last=i;offset=next;
 }
 return linearGradientSource([x*(start-.5),y*(start-.5)],[x*(end-.5),y*(end-.5)],stops,
  {xx:1/scale,xy:0,yx:0,yy:1/scale,x0:-rect.x-rect.width/2,y0:-rect.y-rect.height/2},bounds,image.repeating?'repeat':'pad');
}
