// SPDX-License-Identifier: LGPL-2.0-or-later
// Pixops: Copyright (C) 2000 Red Hat, Inc.
// Saturation: Copyright (C) 1999 The Free Software Foundation.
// GdkPixbuf 2.42 pixops/pixops.c: fixed-point scale_simple filter and
// gdk-pixbuf-util.c saturation. The source pixbuf is straight RGBA; retain
// the source's alpha flag because pixops has distinct RGB rounding paths.
import {decodePixbufPng,type Pixbuf} from './pixbufPaint';
export type PixbufInterpolation='nearest'|'tiles'|'bilinear'|'hyper';
const SHIFT=65536,SUB=16;
const clamp=(n:number,lo:number,hi:number)=>Math.min(hi,Math.max(lo,n));
const trunc=Math.trunc;
function check(p:Pixbuf,w:number,h:number){
 if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w*h>64*1024*1024||p.data.length!==p.width*p.height*4||p.width<1||p.height<1)throw Error('Invalid pixbuf dimensions');
}
function half(b0:number,b1:number):number{
 if(b0>=1||b1<=0)return 0;
 const x0=Math.max(0,b0),x1=Math.min(1,b1);return .5*(x1*x1-x0*x0);
}
function dimension(scale:number,mode:PixbufInterpolation){
 const linear=mode==='bilinear'&&scale>1;
 const n=mode==='hyper'?Math.ceil(1/scale+3):linear?2:Math.ceil(1/scale+1);
 const offset=mode==='hyper'?-1:linear?.5*(1/scale-1):0;
 const weights=new Float64Array(SUB*n);
 for(let s=0;s<SUB;s++){
  const x=s/SUB,a=x+1/scale;
  for(let i=0;i<n;i++)weights[s*n+i]=mode==='hyper'?(half(.5+i-a,.5+i-x)+half(1.5+x-i,1.5+a-i))*scale:linear?((i===0?1-x:x)/scale)*scale:Math.max(0,Math.min(i+1,a)-Math.max(i,x))*scale;
 }
 return {n,offset,weights};
}
function table(x:ReturnType<typeof dimension>,y:ReturnType<typeof dimension>){
 const n=x.n*y.n,weights=new Int32Array(SUB*SUB*n);
 for(let sy=0;sy<SUB;sy++)for(let sx=0;sx<SUB;sx++){
  const offset=(sy*SUB+sx)*n;let total=0;
  for(let i=0;i<y.n;i++)for(let j=0;j<x.n;j++){
   const v=trunc(x.weights[sx*x.n+j]*y.weights[sy*y.n+i]*SHIFT+.5);weights[offset+i*x.n+j]=v;total+=v;
  }
  const correction=SHIFT-total;let remaining=correction;
  for(let d=1,c=correction;c&&remaining;c=trunc(correction/++d))for(let i=n-1;i>=0&&c&&remaining;i--){
   if(weights[offset+i]+c>=0){weights[offset+i]+=c;remaining-=c;if((remaining>0&&remaining<c)||(remaining<0&&remaining>c))c=remaining;}
  }
 }
 return weights;
}
function roundEven(n:number){const f=Math.floor(n);return n-f===.5?f+(f%2):Math.round(n);}
function scaleReal(src:Pixbuf,width:number,height:number,scaleX:number,scaleY:number,mode:PixbufInterpolation):Pixbuf{
 const hasAlpha=src.hasAlpha!==false;
 const result:Pixbuf={width,height,data:new Uint8Array(width*height*4),hasAlpha};
 const {data:dest}=result;
 if(mode!=='nearest'){
  const extra=mode==='hyper'?3:1;
  if(Math.ceil(1/scaleX+extra)*Math.ceil(1/scaleY+extra)>1000){
   const px=Math.sqrt(scaleX),py=Math.sqrt(scaleY);
   src=scaleReal(src,Math.max(1,roundEven(src.width*px)),Math.max(1,roundEven(src.height*py)),px,py,mode);
   scaleX/=px;scaleY/=py;
  }
 }
 const stepX=trunc(SHIFT/scaleX),stepY=trunc(SHIFT/scaleY);
 if(!stepX||!stepY)throw Error('Pixbuf scale exceeds fixed-point range');
 const {data, width:sw,height:sh}=src;
 if(mode==='nearest'){
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
   const i=(clamp(Math.floor((y*stepY+trunc(stepY/2))/SHIFT),0,sh-1)*sw+clamp(Math.floor((x*stepX+trunc(stepX/2))/SHIFT),0,sw-1))*4,j=(y*width+x)*4;
   dest[j]=data[i];dest[j+1]=data[i+1];dest[j+2]=data[i+2];dest[j+3]=hasAlpha?data[i+3]:255;
  }
  return result;
 }
 const fx=dimension(scaleX,mode),fy=dimension(scaleY,mode),weights=table(fx,fy),n=fx.n*fy.n;
 const offX=Math.floor(fx.offset*SHIFT),offY=Math.floor(fy.offset*SHIFT);
 for(let y=0;y<height;y++){
  const ypos=y*stepY+offY,sy=Math.floor(ypos/SHIFT),rowPhase=(Math.floor(ypos/4096)&15)*SUB;
  for(let x=0;x<width;x++){
   const xpos=x*stepX+offX,sx=Math.floor(xpos/SHIFT),wi=(rowPhase+(Math.floor(xpos/4096)&15))*n;
   let r=0,g=0,b=0,a=0;
   for(let i=0;i<fy.n;i++){
    const row=clamp(sy+i,0,sh-1)*sw;
    for(let j=0;j<fx.n;j++){
     const q=(row+clamp(sx+j,0,sw-1))*4,w=weights[wi+i*fx.n+j]*(hasAlpha?data[q+3]:1);
     r+=w*data[q];g+=w*data[q+1];b+=w*data[q+2];a+=w;
    }
   }
   const p=(y*width+x)*4;
   if(hasAlpha){if(a){if(a===0xff0000){dest[p]=r/a;dest[p+1]=g/a;dest[p+2]=b/a;}else{const reciprocal=1/a;dest[p]=r*reciprocal;dest[p+1]=g*reciprocal;dest[p+2]=b*reciprocal;}dest[p+3]=Math.floor(a/SHIFT);}}
   else{
    // scale_line_22_33 uses round-to-nearest; the general line uses ceil.
    // process_pixel at clipped horizontal edges uses its separate 24-bit rounding.
    const edge=sx<0||sx+fx.n>sw;
    const rgb=(v:number)=>edge?Math.floor((v*255+0xffffff)/0x1000000):Math.floor((v+(fx.n===2&&fy.n===2?0x8000:0xffff))/SHIFT);
    dest[p]=rgb(r);dest[p+1]=rgb(g);dest[p+2]=rgb(b);dest[p+3]=255;
   }
  }
 }
 return result;
}
export function scalePixbuf(src:Pixbuf,width:number,height:number,mode:PixbufInterpolation='bilinear'):Pixbuf{
 check(src,width,height);
 if(!['nearest','tiles','bilinear','hyper'].includes(mode))throw Error('Invalid pixbuf interpolation');
 if(width===src.width&&height===src.height)return {...src,data:src.data.slice()};
 return scaleReal(src,width,height,width/src.width,height/src.height,mode);
}
// gtkicontheme.c: GTK_ICON_LOOKUP_FORCE_SIZE ignores the directory
// size and scales the longest actual raster dimension to desired_size*scale.
export function forceIconSize(source:Pixbuf,size:number,scale:number):Pixbuf{
 const factor=size*scale/Math.max(source.width,source.height);
 return scalePixbuf(source,Math.max(1,Math.floor(.5+source.width*factor)),Math.max(1,Math.floor(.5+source.height*factor)),'bilinear');
}
// gdk_pixbuf_new_from_file_at_scale: PNG loader decodes, then the loader
// scales with pixops. JPEG decoder-specific scaling is not implemented here.
export async function decodePixbufAtSize(bytes:Uint8Array,width=-1,height=-1,preserveAspectRatio=true):Promise<Pixbuf>{
 const p=await decodePixbufPng(bytes,{allowProfile:true,maxPixels:64*1024*1024,maxBytes:64*1024*1024});
 let w=p.width,h=p.height;
 if(preserveAspectRatio&&(width>0||height>0)){
  if(width<0){w=trunc(w*height/h);h=height;}
  else if(height<0){h=trunc(h*width/w);w=width;}
  else if(h*width>w*height){w=trunc(.5+w*height/h);h=height;}
  else{h=trunc(.5+h*width/w);w=width;}
 }else{if(width>0)w=width;if(height>0)h=height;}
 return scalePixbuf(p,Math.max(w,1),Math.max(h,1),'bilinear');
}
export function saturateAndPixelate(src:Pixbuf,saturation:number,pixelate=false):Pixbuf{
 check(src,src.width,src.height);saturation=Math.fround(saturation);
 const result={...src,data:src.data.slice()};if(saturation===1&&!pixelate)return result;
 for(let y=0;y<src.height;y++)for(let x=0;x<src.width;x++){
  const i=(y*src.width+x)*4,d=src.data,intensity=trunc(d[i]*.30+d[i+1]*.59+d[i+2]*.11);
  for(let c=0;c<3;c++)result.data[i+c]=pixelate&&(x+y)%2===0?trunc(intensity/2)+127:clamp(trunc(((1-saturation)*intensity+Math.fround(saturation*d[i+c]))*(pixelate?.7:1)),0,255);
 }
 return result;
}
