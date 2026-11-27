// GTK 3.24 gtkcssshadowvalue.c (outset box shadows), gtkcairoblur.c.
// Corner masks are intentionally rasterized at unit device scale; the
// straight side strips use the target device scale, as in GTK.
import {CairoFixedPath,backendPoint,identityMatrix} from './cairo/cairoPathFixed';
import {fillCoverage} from './cairo/cairoFillCoverage';
import {intersectPolygons} from './cairo/cairoPolygonIntersect';
import {torScanConvert} from './cairo/cairoTorScanConverter';
import {clipPolygonEdges} from './cairo/cairoPolygon';
import {imagePattern} from './cairo/cairoImagePattern';
import {cairoSolidArgb32} from './cairo/cairoColor';
import {combine32,mulUn8,PixmanOperator} from './cairo/pixmanCombine32';
import {appendRoundedBox,type Corners,type Rgba} from './roundedLabelPaint';
import type {GtkImageRect} from './gtkLinearImage';

export interface GtkOutsetShadow {readonly x:number;readonly y:number;readonly radius:number;readonly spread:number;readonly color:Rgba}
interface Box extends GtkImageRect {corners:Corners}
const identity=identityMatrix(),zeroCorners: Corners=[[0,0],[0,0],[0,0],[0,0]],factor=3*Math.sqrt(2*Math.PI)/4;
export const gtkBlurExtent=(radius:number)=>Math.floor(radius*factor*1.5+.5);
const rect=(x:number,y:number,right:number,bottom:number):GtkImageRect=>({x,y,width:right-x,height:bottom-y});
const right=(r:GtkImageRect)=>r.x+r.width,bottom=(r:GtkImageRect)=>r.y+r.height;
function grow(box:Box,d:number):Box{
 const corners=box.corners.map(([x,y])=>x&&y&&x+d>0&&y+d>0?[x+d,y+d]:[0,0]) as unknown as Corners;
 return {x:box.x-d,y:box.y-d,width:box.width+2*d,height:box.height+2*d,corners};
}
function path(box:Box,scale:number,p=new CairoFixedPath()):CairoFixedPath{
 appendRoundedBox(p,box.x,box.y,box.width,box.height,scale,box.corners);return p;
}
function rectangle(p:CairoFixedPath,r:GtkImageRect,s:number){
 const point=(x:number,y:number)=>backendPoint(identity,{...identity,xx:s,yy:s},x,y);
 p.moveTo(point(r.x,r.y));p.lineTo(point(right(r),r.y));p.lineTo(point(right(r),bottom(r)));p.lineTo(point(r.x,bottom(r)));p.closePath();
}
// GTK blur_rows/blur_xspan work on the Cairo A8 stride (not width).
export function gtkBoxBlur(mask:Uint8Array,width:number,height:number,radius:number,blurX:boolean,blurY:boolean):Uint8Array{
 if(mask.length!==width*height)throw Error('Invalid GTK blur buffer');
 if(Math.trunc(radius)<=1||!blurX&&!blurY)return mask.slice();
 const stride=Math.ceil(width/4)*4,d=Math.floor(factor*Math.trunc(radius)),data=new Uint8Array(stride*height);
 for(let y=0;y<height;y++)data.set(mask.subarray(y*width,(y+1)*width),y*stride);
 const pass=(vertical:boolean,size:number,shift:number)=>{
  const length=vertical?height:stride,lines=vertical?stride:height,temp=new Uint8Array(length);
  const offset=size%2?Math.floor(size/2):(size-shift)/2;
  for(let j=0;j<lines;j++){
   const index=(i:number)=>vertical?i*stride+j:j*stride+i;
   let sum=0;
   for(let i=-size+offset;i<length+offset;i++){
    if(i>=0&&i<length)sum+=data[index(i)];
    if(i>=offset){
     if(i>=size)sum-=data[index(i-size)];
     temp[i-offset]=Math.floor((sum+Math.floor(size/2))/size);
    }
   }
   for(let i=0;i<length;i++)data[index(i)]=temp[i];
  }
 };
 for(const vertical of [true,false]){
  if(vertical?!blurY:!blurX)continue;
  if(d%2){pass(vertical,d,0);pass(vertical,d,0);pass(vertical,d,0);}
  else{pass(vertical,d,1);pass(vertical,d,-1);pass(vertical,d+1,0);}
 }
 const result=new Uint8Array(width*height);
 for(let y=0;y<height;y++)result.set(data.subarray(y*stride,y*stride+width),y*width);
 return result;
}

export function gtkOutsetShadowOver(dest:Uint32Array,width:number,height:number,scale:number,box:Box,shadow:GtkOutsetShadow):void{
 const bounds={x:0,y:0,width,height};
 if(dest.length!==width*height||!Number.isInteger(scale)||scale<=0||!Number.isInteger(width)||!Number.isInteger(height)||
    ![box.x,box.y,box.width,box.height,shadow.x,shadow.y,shadow.spread].every(Number.isInteger)||shadow.radius<0||shadow.color[3]<0||shadow.color[3]>1)throw Error('Unsupported GTK outset shadow geometry');
 if(!shadow.color[3])return;
 const cr=gtkBlurExtent(shadow.radius),shifted=grow({...box,x:box.x+shadow.x,y:box.y+shadow.y},shadow.spread);
 if(shifted.width<=0||shifted.height<=0)return;
 const outside=shadow.spread+cr+Math.max(Math.abs(shadow.x),Math.abs(shadow.y));
 const clipPath=path(box,scale);rectangle(clipPath,grow(box,outside),scale);
 const clip=fillCoverage(clipPath,bounds,1,0),source=cairoSolidArgb32(...shadow.color);
 const blend=(i:number,a:number)=>{if(a)dest[i]=combine32(PixmanOperator.OVER,dest[i],source,a);};
 const region=rect(Math.floor(shifted.x-cr),Math.floor(shifted.y-cr),Math.ceil(right(shifted)+cr),Math.ceil(bottom(shifted)+cr));
 const seen=new Uint8Array(dest.length);
 const visit=(r:GtkImageRect,fn:(x:number,y:number,i:number)=>void)=>{
  for(let y=Math.max(0,Math.floor(r.y*scale));y<Math.min(height,Math.ceil(bottom(r)*scale));y++)
   for(let x=Math.max(0,Math.floor(r.x*scale));x<Math.min(width,Math.ceil(right(r)*scale));x++){
    const i=y*width+x;if(seen[i])continue;seen[i]=1;fn(x,y,i);
   }
 };
 const geometryMask=(b:Box,w:number,h:number,s:number)=>fillCoverage(path(b,s),{x:0,y:0,width:w,height:h},0,0);
 const solidEdges=()=>torScanConvert(clipPolygonEdges(intersectPolygons(path(shifted,scale).fillEdges(),clipPath.fillEdges(),1,1),[{p1:{x:0,y:0},p2:{x:width*256,y:height*256}}]),bounds,0);
 if(shadow.radius<=1){const mask=solidEdges();for(let i=0;i<mask.length;i++)blend(i,mask[i]);return;}
 for(let c=0;c<4;c++){
  const left=c===0||c===3,top=c<2,[rx,ry]=shifted.corners[c];
  const x1=Math.floor(left?shifted.x-cr:right(shifted)-rx-cr),x2=Math.ceil(left?shifted.x+rx+cr:right(shifted)+cr);
  const y1=Math.floor(top?shifted.y-cr:bottom(shifted)-ry-cr),y2=Math.ceil(top?shifted.y+ry+cr:bottom(shifted)+cr);
  const otherX=Math.max(...shifted.corners.filter((_,i)=>left?i===1||i===2:i===0||i===3).map(r=>r[0]));
  const otherY=Math.max(...shifted.corners.filter((_,i)=>top?i>=2:i<2).map(r=>r[1]));
  const overlapped=left?x2>Math.floor(right(shifted)-otherX-cr):Math.ceil(shifted.x+otherX+cr)>x1;
  const overlapY=top?y2>Math.floor(bottom(shifted)-otherY-cr):Math.ceil(shifted.y+otherY+cr)>y1;
  if(overlapped||overlapY)throw Error('Overlapping GTK shadow corner masks are unsupported');
  const r=rect(x1,y1,x2,y2),w=r.width+cr,h=r.height+cr;
  const mask=geometryMask({x:cr,y:cr,width:r.width*2,height:r.height*2,corners:[[rx,ry],...zeroCorners.slice(1)] as unknown as Corners},w,h,1);
  const blurred=gtkBoxBlur(mask,w,h,shadow.radius,true,true);
  const src=imagePattern({width:w,height:h,pixels:Uint32Array.from(blurred,a=>(a<<24)>>>0)},
   {xx:(left?1:-1)/scale,xy:0,yx:0,yy:(top?1:-1)/scale,x0:left?-x1:x2,y0:top?-y1:y2},bounds,2);
  visit(r,(_x,_y,i)=>blend(i,mulUn8(clip[i],src.word(i)>>>24)));
 }
 for(let side=0;side<4;side++){
  const vertical=side===0||side===2;
  const r=vertical?rect(region.x,side===0?Math.floor(shifted.y-cr):Math.floor(bottom(shifted)-cr),right(region),side===0?Math.ceil(shifted.y+cr):Math.ceil(bottom(shifted)+cr)):
   rect(side===3?Math.floor(shifted.x-cr):Math.floor(right(shifted)-cr),region.y,side===3?Math.ceil(shifted.x+cr):Math.ceil(right(shifted)+cr),bottom(region));
  // The remaining region has already had all corner rectangles removed.
  let x1=width,y1=height,x2=0,y2=0;
  for(let y=Math.max(0,r.y*scale);y<Math.min(height,bottom(r)*scale);y++)for(let x=Math.max(0,r.x*scale);x<Math.min(width,right(r)*scale);x++)if(!seen[y*width+x]){
   x1=Math.min(x1,x);x2=Math.max(x2,x+1);y1=Math.min(y1,y);y2=Math.max(y2,y+1);
  }
  if(x2<=x1||y2<=y1)continue;
  const cx=Math.floor(x1/scale),cy=Math.floor(y1/scale);
  const ox=cx-(vertical?0:cr),oy=cy-(vertical?cr:0);
  const w=vertical?scale:(Math.ceil(x2/scale)-cx+2*cr)*scale,h=vertical?(Math.ceil(y2/scale)-cy+2*cr)*scale:scale;
  const m=geometryMask({...shifted,x:shifted.x-ox,y:shifted.y-oy},w,h,scale);
  const blurred=gtkBoxBlur(m,w,h,shadow.radius*scale,!vertical,vertical);
  visit(r,(x,y,i)=>{
   const u=vertical?((x-ox*scale)%w+w)%w:x-ox*scale,v=vertical?y-oy*scale:((y-oy*scale)%h+h)%h;
   if(u>=0&&v>=0&&u<w&&v<h)blend(i,mulUn8(clip[i],blurred[v*w+u]));
  });
 }
 const mask=solidEdges();visit(region,(_x,_y,i)=>blend(i,mask[i]));
}
