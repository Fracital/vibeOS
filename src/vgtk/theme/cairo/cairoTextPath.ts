// Pango decoration and background paths use the existing Cairo winding fill
// and image compositor on the caller's premultiplied BGRA destination.
import type {TextTarget} from '../textRasterizer';
import {CairoFixedPath} from './cairoPathFixed';
import {cairoFixedFromDouble} from './cairoFixed';
import {fillCoverage} from './cairoFillCoverage';
import {compositeImage,solidSource,type SolidRgba} from './cairoImageComposite';

export type TextPathPoint=readonly [number,number];
export function compositeCairoTextPath(target:TextTarget,paths:readonly (readonly TextPathPoint[])[],color:SolidRgba,aa:number):void{
 const {pixels,width,height,stride,scale}=target;
 if(![width,height,stride].every(Number.isSafeInteger)||width<=0||height<=0||stride<width*4||pixels.byteLength<stride*height||!Number.isFinite(scale)||scale<=0)throw Error('Invalid text path destination');
 const path=new CairoFixedPath();
 const fixed=([x,y]:TextPathPoint)=>({x:cairoFixedFromDouble(x*scale),y:cairoFixedFromDouble(y*scale)});
 for(const points of paths){
  if(!points.length)continue;
  path.moveTo(fixed(points[0]));for(const pt of points.slice(1))path.lineTo(fixed(pt));path.closePath();
 }
 const coverage=fillCoverage(path,{x:0,y:0,width,height},0,aa);
 const words=new Uint32Array(width*height),view=new DataView(pixels.buffer,pixels.byteOffset,pixels.byteLength);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++)words[y*width+x]=view.getUint32(y*stride+x*4,true);
 compositeImage(words,solidSource(color),2,coverage,false,1,width,aa===1);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++)view.setUint32(y*stride+x*4,words[y*width+x],true);
}
