// Cairo 1.18.7 cairo-image-compositor.c, cairo-scaled-font.c and
// cairo-traps-compositor.c. A phase-zero metrics box determines the
// native ADD-mask overlap path and bounded clip; the raster can have
// extra quarter-phase edge pixels outside that box.
import {cairoFixedFromDouble} from './cairoFixed';
import {combine32,combineOverComponentAlpha,PixmanOperator} from './pixmanCombine32';
import type {TextTarget} from '../textRasterizer';

export interface CairoGlyphMask {
 readonly format:0|2|3;readonly componentAlpha:boolean;
 readonly width:number;readonly height:number;readonly stride:number;
 readonly originX:number;readonly originY:number;readonly bytes:Uint8Array;
}
export type CairoGlyphBox=readonly [number,number,number,number];
export interface CairoRunGlyph {
 readonly x:number;readonly y:number; // fractional device origin
 readonly mask:CairoGlyphMask;
 readonly metrics?:CairoGlyphBox; // phase-zero relative device bounds
}
export const cairoGlyphPosition=(v:number)=>Math.floor(v+.125);
export const cairoGlyphPhase=(v:number)=>Math.floor(4*(v+.125))-4*cairoGlyphPosition(v);
export function cairoGlyphMetricBox(points:readonly {x:number;y:number}[],factor:number,hinted:boolean):CairoGlyphBox|undefined{
 if(!points.length)return;
 let x1=Infinity,y1=Infinity,x2=-Infinity,y2=-Infinity;
 for(const p of points){x1=Math.min(x1,p.x*factor);x2=Math.max(x2,p.x*factor);y1=Math.min(y1,-p.y*factor);y2=Math.max(y2,-p.y*factor);}
 if(hinted){x1=Math.floor(x1);y1=Math.floor(y1);x2=Math.ceil(x2);y2=Math.ceil(y2);}
 return [x1,y1,x2,y2];
}
function sample(m:CairoGlyphMask,x:number,y:number):number{
 const row=y*m.stride;
 if(m.format===3)return m.bytes[row+(x>>3)]&(1<<(x&7))?0xffffffff:0;
 if(m.format===2)return (m.bytes[row+x]*0x01010101)>>>0;
 const i=row+x*4;return (m.bytes[i]|m.bytes[i+1]<<8|m.bytes[i+2]<<16|m.bytes[i+3]<<24)>>>0;
}
export function compositeCairoGlyphRun(target:TextTarget,solid:number,glyphs:readonly CairoRunGlyph[]):void{
 const {pixels,width,height,stride}=target;
 if(![width,height,stride].every(Number.isSafeInteger)||width<=0||height<=0||stride<width*4||pixels.byteLength<stride*height)throw Error('Invalid glyph destination');
 const dst=new DataView(pixels.buffer,pixels.byteOffset,pixels.byteLength);
 let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity,overlap=false;
 for(const g of glyphs){
  if(!g.mask.width||!g.mask.height||!g.metrics)continue;
  const x=Math.floor(g.x+.5),y=Math.floor(g.y+.5);
  const [a,b,c,d]=g.metrics.map(v=>cairoFixedFromDouble(v)/256);
  const l=x+a,t=y+b,r=x+c,bb=y+d;
  if(r!==l&&bb!==t&&r>left&&l<right&&bb>top&&t<bottom)overlap=true;
  left=Math.min(left,l);top=Math.min(top,t);right=Math.max(right,r);bottom=Math.max(bottom,bb);
 }
 const clipped=left<0||top<0||right>width||bottom>height;
 left=Math.max(0,Math.floor(left));top=Math.max(0,Math.floor(top));right=Math.min(width,Math.ceil(right));bottom=Math.min(height,Math.ceil(bottom));
 if(right<=left||bottom<=top)return;
 const visit=(g:CairoRunGlyph,fn:(x:number,y:number,m:number)=>void)=>{
  const m=g.mask,ox=cairoGlyphPosition(g.x)-m.originX,oy=cairoGlyphPosition(g.y)-m.originY;
  // Native uses a bounded clip region when the destination cuts into the
  // metrics box. Otherwise a no-mask run retains fractional edge pixels.
  const l=overlap||clipped?left:0,t=overlap||clipped?top:0,r=overlap||clipped?right:width,b=overlap||clipped?bottom:height;
  for(let y=Math.max(0,t-oy);y<Math.min(m.height,b-oy);y++)for(let x=Math.max(0,l-ox);x<Math.min(m.width,r-ox);x++){
   const v=sample(m,x,y);if(v)fn(ox+x,oy+y,v);
  }
 };
 const blend=(x:number,y:number,m:number,ca:boolean)=>{
  const i=y*stride+x*4,d=dst.getUint32(i,true);
  dst.setUint32(i,ca?combineOverComponentAlpha(d,solid,m):combine32(PixmanOperator.OVER,d,solid,m>>>24),true);
 };
 if(!overlap){for(const g of glyphs)visit(g,(x,y,m)=>blend(x,y,m,g.mask.format===0&&g.mask.componentAlpha));return;}
 const w=right-left,h=bottom-top,mask=new Uint32Array(w*h),ca=glyphs.some(g=>g.mask.format===0&&g.mask.componentAlpha);
 for(const g of glyphs)visit(g,(x,y,m)=>{const i=(y-top)*w+x-left;mask[i]=combine32(PixmanOperator.ADD,mask[i],m);});
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const m=mask[y*w+x];if(m)blend(left+x,top+y,m,ca);}
}
