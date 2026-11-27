import {identityClientFilter} from './pixbufPaint';
// GTK gtkroundedbox.c: unit-arc cache, CSS corner radius clamping and
// _gtk_rounded_box_path. Cairo's fixed paths and pixman remain shared
// renderer-owned primitives. Browser canvas uploads already composited pixels.
import {CairoFixedPath,backendPoint,identityMatrix} from './cairo/cairoPathFixed';
import {appendArc} from './cairo/cairoArc';
import {fillCoverage} from './cairo/cairoFillCoverage';
import {cairoSolidArgb32} from './cairo/cairoColor';
import {combine32,PixmanOperator} from './cairo/pixmanCombine32';
import {clearClientRaster,publishClientRgba} from './clientPaintRaster';
export type Radius=readonly [number,number];
export type Rgba=readonly [number,number,number,number];
const identity=identityMatrix();
// GTK constructs each arc on a unit-scale Cairo image surface first,
// copies the fixed path and then appends it under ellipse's CTM.
function unitArc(start:number,end:number){
 const path=new CairoFixedPath();const point=(x:number,y:number)=>backendPoint(identity,identity,x,y);
 appendArc({lineTo:(x,y)=>path.lineTo(point(x,y)),curveTo:(x,y,u,v,a,b)=>path.curveTo(point(x,y),point(u,v),point(a,b))},identity,.1,0,0,1,start,end);
 return path.commands();
}
const arcs=[unitArc(Math.PI,Math.PI*1.5),unitArc(-Math.PI*.5,0),unitArc(0,Math.PI*.5),unitArc(Math.PI*.5,Math.PI)];
export type Corners=readonly [Radius,Radius,Radius,Radius];
export function appendRoundedBox(path:CairoFixedPath,x:number,y:number,width:number,height:number,scale:number,corners:Corners):void{
 if(width<=0||height<=0||corners.some(r=>r.some(v=>!Number.isFinite(v)||v<0)))throw Error('Invalid rounded box geometry');
 const [a,b,c,d]=corners;
 const f=Math.min(1,width/(a[0]+b[0]),height/(b[1]+c[1]),width/(c[0]+d[0]),height/(d[1]+a[1]));
 const radius=corners.map(([x,y])=>[x*f,y*f]);
 const device={...identity,xx:scale,yy:scale};path.newSubPath();
 for(let i=0;i<4;i++){
  const [rx,ry]=radius[i],xc=x+(i===0||i===3?rx:width-rx),yc=y+(i<2?ry:height-ry);
  if(rx<=0||ry<=0){path.lineTo(backendPoint(identity,device,xc,yc));continue;}
  const m={xx:rx,xy:0,yx:0,yy:ry,x0:xc,y0:yc};
  const transform=(p:{x:number;y:number})=>backendPoint(m,device,p.x/256,p.y/256);
  for(const cmd of arcs[i]){if(cmd.type===0||cmd.type===1)path.lineTo(transform(cmd.point));else if(cmd.type===2)path.curveTo(...cmd.points.map(transform) as [ReturnType<typeof transform>,ReturnType<typeof transform>,ReturnType<typeof transform>]);}
 }
 path.closePath();
}
export function roundedLabelPixels(width:number,height:number,scale:number,corners:Corners,color:Rgba,backdrop:Rgba):Uint8ClampedArray<ArrayBuffer>{
 const w=Math.round(width*scale),h=Math.round(height*scale);
 if(w<=0||h<=0||w*h>16777216)throw Error('Invalid rounded label geometry');
 const path=new CairoFixedPath();appendRoundedBox(path,0,0,width,height,scale,corners);
 const mask=fillCoverage(path,{x:0,y:0,width:w,height:h},0,0),source=cairoSolidArgb32(...color),dest=cairoSolidArgb32(...backdrop);
 // Cairo image-compositor.c solid opaque lerp spans round with 0x7f,
 // unlike pixman OVER's 0x80. This is observable even on a one-pixel edge.
 const mul=(v:number,a:number)=>{const t=v*a+127;return (t+(t>>8))>>8;};
 const out=new Uint8ClampedArray(w*h*4);for(let i=0;i<mask.length;i++){
  const a=mask[i];
  if(color[3]===1&&backdrop[3]===1){
   for(let j=0;j<3;j++){const shift=16-j*8;out[i*4+j]=Math.min(255,mul((source>>>shift)&255,a)+mul((dest>>>shift)&255,255-a));}
   out[i*4+3]=255;
  }else{const v=combine32(PixmanOperator.OVER,dest,source,a);out[i*4]=(v>>>16)&255;out[i*4+1]=(v>>>8)&255;out[i*4+2]=v&255;out[i*4+3]=v>>>24;}
 }
 return out;
}
export function cssRoundedColor(css:string):Rgba|undefined{const m=/^rgba?\((.*)\)$/.exec(css);if(!m)return;const a=m[1].split(/[,\s/]+/).filter(Boolean).map(Number);if((a.length!==3&&a.length!==4)||a.some(x=>!Number.isFinite(x)))return;return [a[0]/255,a[1]/255,a[2]/255,a[3]??1];}
export function roundedBackdrop(node:HTMLElement):Rgba|undefined{for(let e=node.parentElement;e;e=e.parentElement){const s=getComputedStyle(e);if(s.backgroundImage!=='none'||s.opacity!=='1'||!identityClientFilter(e,s)||s.mixBlendMode!=='normal')return;const c=cssRoundedColor(s.backgroundColor);if(!c||c[3]===0)continue;if(c[3]===1)return c;return;}}
const installed=new WeakSet<Document>();
// Solid rounded empty labels are GTK CSS gadgets, not browser rounded boxes.
// Only paint where the complete opaque backdrop is known; other cases keep CSS.
export function installRoundedLabelPaint(doc:Document):void{
 if(installed.has(doc))return;installed.add(doc);
 const painted='data-vgtk-rounded-label-painted';
 const style=doc.createElement('style');
 style.textContent='[data-vgtk-rounded-label-painted]{background-color:transparent!important}';
 doc.head.append(style);
 const cache=new WeakMap<HTMLElement,{key:string;canvas:HTMLCanvasElement;position:string}>();
 const resize=new ResizeObserver(()=>schedule());const observed=new WeakSet<HTMLElement>();let pending=false;
 function paint(){pending=false;for(const node of doc.querySelectorAll<HTMLElement>('.g-label[data-vgtk-empty-label],[data-vgtk-rounded-label-painted]')){
  if(!observed.has(node)){resize.observe(node);observed.add(node);}
  const old=cache.get(node);
  // Read the theme's unsuppressed paint. This attribute is not observed
  // by this painter, and is restored before returning to the browser.
  node.removeAttribute(painted);
  const s=getComputedStyle(node),rect=node.getBoundingClientRect(),bg=roundedBackdrop(node),color=cssRoundedColor(s.backgroundColor),scale=doc.defaultView?.devicePixelRatio??1;
  const corner=(r:string):Radius=>{const [x,y=x]=r.split(' ');const length=(v:string,n:number)=>v.endsWith('%')?parseFloat(v)*n/100:parseFloat(v)||0;return [length(x,rect.width),length(y,rect.height)];};
  const corners=[s.borderTopLeftRadius,s.borderTopRightRadius,s.borderBottomRightRadius,s.borderBottomLeftRadius].map(corner) as [Radius,Radius,Radius,Radius];
  const eligible=node.matches('.g-label[data-vgtk-empty-label]')&&rect.width>0&&rect.height>0&&bg&&color&&color[3]===1&&corners.some(r=>r[0]>0&&r[1]>0)&&s.backgroundImage==='none'&&s.boxShadow==='none'&&s.opacity==='1'&&s.transform==='none'&&[s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth].every(v=>parseFloat(v)===0);
  if(!eligible){if(old){clearClientRaster(old.canvas);old.canvas.remove();node.style.position=old.position;cache.delete(node);}continue;}
  const key=JSON.stringify([rect.width,rect.height,scale,corners,color,bg]);if(old?.key===key){node.setAttribute(painted,'');continue;}
  const canvas=old?.canvas??doc.createElement('canvas'),position=old?.position??node.style.position;
  if(s.position==='static')node.style.position='relative';
  Object.assign(canvas.style,{position:'absolute',inset:'0',width:'100%',height:'100%',pointerEvents:'none'});canvas.setAttribute('aria-hidden','true');canvas.width=Math.round(rect.width*scale);canvas.height=Math.round(rect.height*scale);
  const pixels=roundedLabelPixels(rect.width,rect.height,scale,corners,color!,bg!);canvas.getContext('2d')!.putImageData(new ImageData(pixels,canvas.width,canvas.height),0,0);
  if(!old)node.append(canvas);publishClientRgba(canvas,pixels);node.setAttribute(painted,'');cache.set(node,{key,canvas,position});
 }}
 function schedule(){if(!pending){pending=true;doc.defaultView?.requestAnimationFrame(paint);}}
 new MutationObserver(schedule).observe(doc.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style','hidden','data-vgtk-empty-label']});
 doc.addEventListener('vgtk:theme-changed',schedule);doc.defaultView?.addEventListener('resize',schedule);schedule();
}
