// Pango decoration and background paths use the existing Cairo winding fill
// and image compositor on the caller's premultiplied BGRA destination.
import type {TextTarget} from '../textRasterizer';
import {CairoFixedPath} from './cairoPathFixed';
import {cairoFixedFromDouble} from './cairoFixed';
import {fillCoverage} from './cairoFillCoverage';
import {strokeCoverage} from './cairoStrokeCoverage';
import {appendArc} from './cairoArc';
import {compositeImage,solidSource,type SolidRgba} from './cairoImageComposite';

export type TextPathPoint=readonly [number,number];
function paintTextPath(target:TextTarget,paths:readonly (readonly TextPathPoint[])[],color:SolidRgba,aa:number,lineWidth?:number,circle?:{x:number;y:number;r:number}):void{
 const {pixels,width,height,stride,scale}=target;
 if(![width,height,stride].every(Number.isSafeInteger)||width<=0||height<=0||stride<width*4||pixels.byteLength<stride*height||!Number.isFinite(scale)||scale<=0)throw Error('Invalid text path destination');
 const path=new CairoFixedPath();
 const fixed=([x,y]:TextPathPoint)=>({x:cairoFixedFromDouble(x*scale),y:cairoFixedFromDouble(y*scale)});
 for(const points of paths){
  if(!points.length)continue;
  path.moveTo(fixed(points[0]));for(const pt of points.slice(1))path.lineTo(fixed(pt));path.closePath();
 }
 if(circle){
  const {x,y,r}=circle;
  appendArc({lineTo:(x,y)=>path.lineTo(fixed([x,y])),curveTo:(x1,y1,x2,y2,x3,y3)=>path.curveTo(fixed([x1,y1]),fixed([x2,y2]),fixed([x3,y3]))},{xx:1,xy:0,yx:0,yy:1,x0:0,y0:0},.1,x,y,r,0,2*Math.PI);path.closePath();
 }
 const bounds={x:0,y:0,width,height};
 const coverage=lineWidth===undefined?fillCoverage(path,bounds,0,aa):strokeCoverage(path,{width:lineWidth,cap:0,join:0,miterLimit:2},{xx:scale,xy:0,yx:0,yy:scale,x0:0,y0:0},{dashes:[],offset:0},bounds,aa);
 const words=new Uint32Array(width*height),view=new DataView(pixels.buffer,pixels.byteOffset,pixels.byteLength);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++)words[y*width+x]=view.getUint32(y*stride+x*4,true);
 compositeImage(words,solidSource(color),2,coverage,false,1,width,aa===1);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++)view.setUint32(y*stride+x*4,words[y*width+x],true);
}

export function compositeCairoTextPath(target:TextTarget,paths:readonly (readonly TextPathPoint[])[],color:SolidRgba,aa:number):void{
 paintTextPath(target,paths,color,aa);
}
export function strokeCairoTextPath(target:TextTarget,paths:readonly (readonly TextPathPoint[])[],color:SolidRgba,aa:number,lineWidth:number):void{
 paintTextPath(target,paths,color,aa,lineWidth);
}
export function fillCairoTextCircle(target:TextTarget,x:number,y:number,r:number,color:SolidRgba,aa:number):void{
 paintTextPath(target,[],color,aa,undefined,{x,y,r});
}
