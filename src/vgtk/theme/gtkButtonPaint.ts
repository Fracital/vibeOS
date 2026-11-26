// GTK 3.24 gtkrenderbackground.c, gtkrenderborder.c, gtkroundedbox.c,
// gtkcssshadowvalue.c. Device-pixel painting of a rounded CSS box.
// Outset and blurred shadows are not part of this core painter.
import {CairoFixedPath,backendPoint,identityMatrix} from './cairo/cairoPathFixed';
import {appendArc} from './cairo/cairoArc';
import {fillCoverage} from './cairo/cairoFillCoverage';
import {intersectPolygons} from './cairo/cairoPolygonIntersect';
import {torScanConvert} from './cairo/cairoTorScanConverter';
import {clipPolygonEdges} from './cairo/cairoPolygon';
import {compositeImage,solidSource} from './cairo/cairoImageComposite';
import {cairoSolidArgb32} from './cairo/cairoColor';
import {appendRoundedBox,type Corners,type Rgba} from './roundedLabelPaint';
import {gtkBlurExtent,gtkOutsetShadowOver,type GtkOutsetShadow} from './gtkOutsetShadow';
import {gtkLinearImageSource,type GtkLinearImage,type GtkImageRect} from './gtkLinearImage';

type Quad<T>=readonly [T,T,T,T];
interface RoundedBox extends GtkImageRect {corners:Corners}
export interface GtkButtonCoreStyle{
 readonly corners:Corners;
 readonly borderWidths:Quad<number>;
 readonly borderColors:Quad<Rgba>;
 readonly background:Rgba;
 readonly backdrop:Rgba;
 readonly image?:GtkLinearImage;
 readonly backgroundClip:'border-box'|'padding-box';
 readonly backgroundOrigin:'border-box'|'padding-box';
 readonly inset?:{readonly x:number;readonly y:number;readonly spread:number;readonly color:Rgba};
}
const identity=identityMatrix();
function shrink(box:RoundedBox,[top,right,bottom,left]:Quad<number>):RoundedBox{
 const corners=box.corners.map(([x,y],i)=>{
  const a=x-(i===0||i===3?left:right),b=y-(i<2?top:bottom);
  return x>0&&y>0&&a>0&&b>0?[a,b]:[0,0];
 }) as unknown as Corners;
 return {x:box.x+left,y:box.y+top,width:box.width-left-right,height:box.height-top-bottom,corners};
}
function clampBox(box:RoundedBox):RoundedBox{
 const [a,b,c,d]=box.corners,f=Math.min(1,box.width/(a[0]+b[0]),box.height/(b[1]+c[1]),box.width/(c[0]+d[0]),box.height/(d[1]+a[1]));
 return {...box,corners:box.corners.map(([x,y])=>[x*f,y*f]) as unknown as Corners};
}
function boxPath(box:RoundedBox,scale:number,path=new CairoFixedPath()):CairoFixedPath{
 appendRoundedBox(path,box.x,box.y,box.width,box.height,scale,box.corners);return path;
}
const arcCache=new Map<string,ReturnType<CairoFixedPath['commands']>>();
function ellipse(path:CairoFixedPath,box:RoundedBox,corner:number,start:number,end:number,scale:number,negative=false){
 const [rx,ry]=box.corners[corner],xc=box.x+(corner===0||corner===3?rx:box.width-rx),yc=box.y+(corner<2?ry:box.height-ry);
 const device={...identity,xx:scale,yy:scale};
 if(rx<=0||ry<=0){path.lineTo(backendPoint(identity,device,xc,yc));return;}
 const key=[start,end,negative].join(':');let arc=arcCache.get(key);
 if(!arc){
  const p=new CairoFixedPath(),point=(x:number,y:number)=>backendPoint(identity,identity,x,y);
  appendArc({lineTo:(x,y)=>p.lineTo(point(x,y)),curveTo:(x,y,u,v,a,b)=>p.curveTo(point(x,y),point(u,v),point(a,b))},identity,.1,0,0,1,start,end,!negative);
  arc=p.commands();arcCache.set(key,arc);
 }
 const m={xx:rx,xy:0,yx:0,yy:ry,x0:xc,y0:yc},transform=(p:{x:number;y:number})=>backendPoint(m,device,p.x/256,p.y/256);
 for(const cmd of arc){if(cmd.type===0||cmd.type===1)path.lineTo(transform(cmd.point));else if(cmd.type===2)path.curveTo(...cmd.points.map(transform) as [ReturnType<typeof transform>,ReturnType<typeof transform>,ReturnType<typeof transform>]);}
}
// _gtk_rounded_box_path_{top,right,bottom,left}: equal-colored sides
// share one fill, not a separate antialiased blend per side.
function sidePath(path:CairoFixedPath,outer:RoundedBox,inner:RoundedBox,side:number,widths:Quad<number>,scale:number){
 if(!widths[side])return;
 const q=Math.PI/4,previous=widths[(side+3)%4],next=widths[(side+1)%4];
 const starts=[previous?5*q:Math.PI,previous?7*q:3*Math.PI/2,previous?q:0,previous?3*q:Math.PI/2];
 const middles=[3*Math.PI/2,0,Math.PI/2,Math.PI];
 const ends=[next?7*q:0,next?q:Math.PI/2,next?3*q:Math.PI,next?5*q:3*Math.PI/2];
 const a=starts[side],b=middles[side],c=ends[side],j=(side+1)%4;
 path.newSubPath();ellipse(path,outer,side,a,b,scale);ellipse(path,outer,j,b,c,scale);
 ellipse(path,inner,j,c,b,scale,true);ellipse(path,inner,side,b,a,scale,true);path.closePath();
}
export function gtkButtonCorePixels(width:number,height:number,scale:number,style:GtkButtonCoreStyle,initial?:Uint32Array):Uint32Array{
 const w=Math.round(width*scale),h=Math.round(height*scale),bounds={x:0,y:0,width:w,height:h};
 if(w<=0||h<=0||w*h>16777216||style.borderWidths.some(v=>!Number.isFinite(v)||v<0))throw Error('Invalid GTK button box');
 const outer=clampBox({x:0,y:0,width,height,corners:style.corners}),inner=shrink(outer,style.borderWidths);
 if(inner.width<=0||inner.height<=0)throw Error('Invalid GTK padding box');
 if(initial&&initial.length!==w*h)throw Error('Invalid GTK button backdrop');
 const dest=initial?initial.slice():new Uint32Array(w*h);if(!initial)dest.fill(cairoSolidArgb32(...style.backdrop));
 const draw=(path:CairoFixedPath,color:Rgba,rule:0|1=0)=>compositeImage(dest,solidSource(color),2,fillCoverage(path,bounds,rule,0),false,1,w);
 const clip=style.backgroundClip==='border-box'?outer:inner,origin=style.backgroundOrigin==='border-box'?outer:inner;
 draw(boxPath(clip,scale),style.background);
 if(style.image){
  // Image rectangle clipped against the rounded background clip. The
  // padding-box rectangle itself has integer edges for GTK allocations.
  const p=new CairoFixedPath(),point=(x:number,y:number)=>backendPoint(identity,{...identity,xx:scale,yy:scale},x,y);
  p.moveTo(point(origin.x,origin.y));p.lineTo(point(origin.x+origin.width,origin.y));p.lineTo(point(origin.x+origin.width,origin.y+origin.height));p.lineTo(point(origin.x,origin.y+origin.height));p.closePath();
  const edges=intersectPolygons(boxPath(clip,scale).fillEdges(),p.fillEdges());
  const mask=torScanConvert(clipPolygonEdges(edges,[{p1:{x:0,y:0},p2:{x:w*256,y:h*256}}]),bounds,0);
  compositeImage(dest,gtkLinearImageSource(style.image,origin,scale,bounds),2,mask,false,1,w);
 }
 if(style.inset&&style.inset.color[3]>0){
  const {x,y,spread,color}=style.inset;
  const shifted=shrink({...inner,x:inner.x+x,y:inner.y+y},[spread,spread,spread,spread]);
  // GtkCssShadowValue: padding-box clip, then EVEN_ODD between a
  // rectangle enclosing the clip and the displaced, shrunk rounded box.
  const p=new CairoFixedPath(),point=(x:number,y:number)=>backendPoint(identity,{...identity,xx:scale,yy:scale},x,y);
  p.moveTo(point(inner.x,inner.y));p.lineTo(point(inner.x+inner.width,inner.y));p.lineTo(point(inner.x+inner.width,inner.y+inner.height));p.lineTo(point(inner.x,inner.y+inner.height));p.closePath();
  if(shifted.width>0&&shifted.height>0)boxPath(shifted,scale,p);
  const edges=intersectPolygons(p.fillEdges(),boxPath(inner,scale).fillEdges(),1,0);
  const mask=torScanConvert(clipPolygonEdges(edges,[{p1:{x:0,y:0},p2:{x:w*256,y:h*256}}]),bounds,0);
  compositeImage(dest,solidSource(color),2,mask,false,1,w);
 }
 const equal=(a:Rgba,b:Rgba)=>a.every((v,i)=>v===b[i]);
 if(style.borderColors.every(c=>equal(c,style.borderColors[0]))){
  draw(boxPath(inner,scale,boxPath(outer,scale)),style.borderColors[0],1);
 }else{
  const done=new Set<number>();
  for(let i=0;i<4;i++)if(!done.has(i)){
   const p=new CairoFixedPath();
   for(let j=i;j<4;j++)if(equal(style.borderColors[i],style.borderColors[j])){done.add(j);sidePath(p,outer,inner,j,style.borderWidths,scale);}
   draw(p,style.borderColors[i],1);
  }
 }
 return dest;
}

// GTK paints the outset shadow before the background and frame. Preserve
// the shadow underneath the antialiased corner rather than blending a
// separately flattened opaque button over it.
export function gtkButtonBoxPixels(width:number,height:number,scale:number,style:GtkButtonCoreStyle,outset?:GtkOutsetShadow){
 if(![width,height,scale].every(Number.isInteger)||width<=0||height<=0||scale<=0)throw Error('Invalid GTK button allocation');
 if(outset&&(![outset.x,outset.y,outset.radius,outset.spread].every(Number.isFinite)||outset.radius<0))throw Error('Invalid GTK button shadow');
 const margin=outset&&outset.color[3]>0?Math.max(0,Math.ceil(outset.spread+gtkBlurExtent(outset.radius)+Math.max(Math.abs(outset.x),Math.abs(outset.y)))):0;
 const w=(width+2*margin)*scale,h=(height+2*margin)*scale,n=width*scale,m=height*scale,d=margin*scale;
 if(!Number.isSafeInteger(w*h)||w*h>16777216)throw Error('Invalid GTK button surface');
 const pixels=new Uint32Array(w*h);pixels.fill(cairoSolidArgb32(...style.backdrop));
 const box=clampBox({x:margin,y:margin,width,height,corners:style.corners});
 if(outset&&outset.color[3]>0)gtkOutsetShadowOver(pixels,w,h,scale,box,outset);
 const under=new Uint32Array(n*m);
 for(let y=0;y<m;y++)under.set(pixels.subarray((y+d)*w+d,(y+d)*w+d+n),y*n);
 const core=gtkButtonCorePixels(width,height,scale,style,under);
 for(let y=0;y<m;y++)pixels.set(core.subarray(y*n,(y+1)*n),(y+d)*w+d);
 return {width:w,height:h,margin,pixels};
}
