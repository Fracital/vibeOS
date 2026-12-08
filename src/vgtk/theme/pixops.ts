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
 const fx=dimension(scaleX,mode),fy=dimension(scaleY,mode),weights=table(fx,fy),fxn=fx.n,fyn=fy.n,n=fxn*fyn;
 const offX=Math.floor(fx.offset*SHIFT),offY=Math.floor(fy.offset*SHIFT);
 const rowBases=new Int32Array(fyn);
 const sw4=sw*4,maxX=sw-fxn;
 if(!hasAlpha){
  const roundAdd=fxn===2&&fyn===2?0x8000:0xffff;
  for(let y=0;y<height;y++){
   const ypos=y*stepY+offY,sy=Math.floor(ypos/SHIFT),rowPhase=(Math.floor(ypos/4096)&15)*SUB;
   for(let i=0;i<fyn;i++){const ry=sy+i;rowBases[i]=(ry<0?0:ry>=sh?sh-1:ry)*sw4;}
   let p=y*width*4;
   const r0=rowBases[0],r1=fyn>1?rowBases[1]:0,r2=fyn>2?rowBases[2]:0;
   for(let x=0;x<width;x++,p+=4){
    const xpos=x*stepX+offX,sx=Math.floor(xpos/SHIFT),wi=(rowPhase+(Math.floor(xpos/4096)&15))*n;
    if(sx>=0&&sx<=maxX){
     const sx4=sx<<2;
     let r=0,g=0,b=0;
     if(fxn===2&&fyn===2){
      const q0=r0+sx4,q1=r1+sx4;
      const w0=weights[wi],w1=weights[wi+1],w2=weights[wi+2],w3=weights[wi+3];
      r=w0*data[q0]+w1*data[q0+4]+w2*data[q1]+w3*data[q1+4];
      g=w0*data[q0+1]+w1*data[q0+5]+w2*data[q1+1]+w3*data[q1+5];
      b=w0*data[q0+2]+w1*data[q0+6]+w2*data[q1+2]+w3*data[q1+6];
     }else if(fxn===3&&fyn===3){
      const q0=r0+sx4,q1=r1+sx4,q2=r2+sx4;
      const w0=weights[wi],w1=weights[wi+1],w2=weights[wi+2],w3=weights[wi+3],w4=weights[wi+4],w5=weights[wi+5],w6=weights[wi+6],w7=weights[wi+7],w8=weights[wi+8];
      r=w0*data[q0]+w1*data[q0+4]+w2*data[q0+8]+w3*data[q1]+w4*data[q1+4]+w5*data[q1+8]+w6*data[q2]+w7*data[q2+4]+w8*data[q2+8];
      g=w0*data[q0+1]+w1*data[q0+5]+w2*data[q0+9]+w3*data[q1+1]+w4*data[q1+5]+w5*data[q1+9]+w6*data[q2+1]+w7*data[q2+5]+w8*data[q2+9];
      b=w0*data[q0+2]+w1*data[q0+6]+w2*data[q0+10]+w3*data[q1+2]+w4*data[q1+6]+w5*data[q1+10]+w6*data[q2+2]+w7*data[q2+6]+w8*data[q2+10];
     }else{
      let wIdx=wi;
      for(let i=0;i<fyn;i++){
       let q=rowBases[i]+sx4;
       for(let j=0;j<fxn;j++,q+=4){
        const w=weights[wIdx++];
        r+=w*data[q];g+=w*data[q+1];b+=w*data[q+2];
       }
      }
     }
     dest[p]=(r+roundAdd)>>16;dest[p+1]=(g+roundAdd)>>16;dest[p+2]=(b+roundAdd)>>16;dest[p+3]=255;
    }else{
     let r=0,g=0,b=0,wIdx=wi;
     for(let i=0;i<fyn;i++){
      const rb=rowBases[i];
      for(let j=0;j<fxn;j++){
       const cx=sx+j,q=rb+(cx<0?0:cx>=sw?sw-1:cx)*4,w=weights[wIdx++];
       r+=w*data[q];g+=w*data[q+1];b+=w*data[q+2];
      }
     }
     // process_pixel at clipped horizontal edges uses its separate 24-bit rounding.
     dest[p]=Math.floor((r*255+0xffffff)/0x1000000);
     dest[p+1]=Math.floor((g*255+0xffffff)/0x1000000);
     dest[p+2]=Math.floor((b*255+0xffffff)/0x1000000);
     dest[p+3]=255;
    }
   }
  }
  return result;
 }
 for(let y=0;y<height;y++){
  const ypos=y*stepY+offY,sy=Math.floor(ypos/SHIFT),rowPhase=(Math.floor(ypos/4096)&15)*SUB;
  for(let i=0;i<fyn;i++){const ry=sy+i;rowBases[i]=(ry<0?0:ry>=sh?sh-1:ry)*sw4;}
  let p=y*width*4;
  const r0=rowBases[0],r1=fyn>1?rowBases[1]:0,r2=fyn>2?rowBases[2]:0;
  for(let x=0;x<width;x++,p+=4){
   const xpos=x*stepX+offX,sx=Math.floor(xpos/SHIFT),wi=(rowPhase+(Math.floor(xpos/4096)&15))*n;
   let r=0,g=0,b=0,a=0;
   if(sx>=0&&sx<=maxX){
    const sx4=sx<<2;
    if(fxn===2&&fyn===2){
     const q0=r0+sx4,q1=r1+sx4;
     const w0=weights[wi]*data[q0+3],w1=weights[wi+1]*data[q0+7],w2=weights[wi+2]*data[q1+3],w3=weights[wi+3]*data[q1+7];
     r=w0*data[q0]+w1*data[q0+4]+w2*data[q1]+w3*data[q1+4];
     g=w0*data[q0+1]+w1*data[q0+5]+w2*data[q1+1]+w3*data[q1+5];
     b=w0*data[q0+2]+w1*data[q0+6]+w2*data[q1+2]+w3*data[q1+6];
     a=w0+w1+w2+w3;
    }else if(fxn===3&&fyn===3){
     const q0=r0+sx4,q1=r1+sx4,q2=r2+sx4;
     const w0=weights[wi]*data[q0+3],w1=weights[wi+1]*data[q0+7],w2=weights[wi+2]*data[q0+11];
     const w3=weights[wi+3]*data[q1+3],w4=weights[wi+4]*data[q1+7],w5=weights[wi+5]*data[q1+11];
     const w6=weights[wi+6]*data[q2+3],w7=weights[wi+7]*data[q2+7],w8=weights[wi+8]*data[q2+11];
     r=w0*data[q0]+w1*data[q0+4]+w2*data[q0+8]+w3*data[q1]+w4*data[q1+4]+w5*data[q1+8]+w6*data[q2]+w7*data[q2+4]+w8*data[q2+8];
     g=w0*data[q0+1]+w1*data[q0+5]+w2*data[q0+9]+w3*data[q1+1]+w4*data[q1+5]+w5*data[q1+9]+w6*data[q2+1]+w7*data[q2+5]+w8*data[q2+9];
     b=w0*data[q0+2]+w1*data[q0+6]+w2*data[q0+10]+w3*data[q1+2]+w4*data[q1+6]+w5*data[q1+10]+w6*data[q2+2]+w7*data[q2+6]+w8*data[q2+10];
     a=w0+w1+w2+w3+w4+w5+w6+w7+w8;
    }else{
     let wIdx=wi;
     for(let i=0;i<fyn;i++){
      let q=rowBases[i]+sx4;
      for(let j=0;j<fxn;j++,q+=4){
       const w=weights[wIdx++]*data[q+3];
       if(w){r+=w*data[q];g+=w*data[q+1];b+=w*data[q+2];a+=w;}
      }
     }
    }
   }else{
    let wIdx=wi;
    for(let i=0;i<fyn;i++){
     const rb=rowBases[i];
     for(let j=0;j<fxn;j++){
      const cx=sx+j,q=rb+(cx<0?0:cx>=sw?sw-1:cx)*4,w=weights[wIdx++]*data[q+3];
      if(w){r+=w*data[q];g+=w*data[q+1];b+=w*data[q+2];a+=w;}
     }
    }
   }
   if(a){
    if(a===0xff0000){dest[p]=r/a;dest[p+1]=g/a;dest[p+2]=b/a;}
    else{const reciprocal=1/a;dest[p]=r*reciprocal;dest[p+1]=g*reciprocal;dest[p+2]=b*reciprocal;}
    dest[p+3]=a>>16;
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
// Straight-alpha RGBA extraction from a Cairo image surface (rgb24 or
// premultiplied argb32) for putImageData. Lives in vgtk-pixops so the
// million-pixel wallpaper pass runs outside the bytecode VM.
export function cairoSurfaceToRgba(
 data:Uint8Array,width:number,height:number,rgb24:boolean,
 rx:number,ry:number,rw:number,rh:number
):Uint8ClampedArray<ArrayBuffer>{
 const w=Math.max(0,rw),h=Math.max(0,rh);
 const out=new Uint8ClampedArray(w*h*4);
 const x0=Math.max(0,-rx),y0=Math.max(0,-ry);
 const x1=Math.min(w,width-rx),y1=Math.min(h,height-ry);
 if(x0>=x1||y0>=y1)return out;
 const copyBytes=(x1-x0)*4;
 if(rgb24){
  for(let y=y0;y<y1;y++){
   const srcRow=((ry+y)*width+(rx+x0))*4,dstRow=(y*w+x0)*4;
   out.set(data.subarray(srcRow,srcRow+copyBytes),dstRow);
   for(let q=dstRow+3,end=dstRow+copyBytes;q<end;q+=4)out[q]=255;
  }
  return out;
 }
 for(let y=y0;y<y1;y++){
  let p=((ry+y)*width+(rx+x0))*4,q=(y*w+x0)*4;
  const end=q+copyBytes;
  while(q<end){
   const a=data[p+3];
   if(a===255){
    out[q]=data[p];out[q+1]=data[p+1];out[q+2]=data[p+2];out[q+3]=255;
   }else if(a!==0){
    const inv=255/a;
    out[q]=Math.min(255,Math.round(data[p]*inv));
    out[q+1]=Math.min(255,Math.round(data[p+1]*inv));
    out[q+2]=Math.min(255,Math.round(data[p+2]*inv));
    out[q+3]=a;
   }
   p+=4;q+=4;
  }
 }
 return out;
}
function paethPredictor(a:number,b:number,c:number):number{
 const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);
 return pa<=pb&&pa<=pc?a:pb<=pc?b:c;
}
// Adaptive libpng row filtering in vgtk-pixops so PNG encoding does not run
// byte-by-byte inside the bytecode VM. fast=true uses Sub filtering for UI
// icon blobs where byte-identical libpng output is not required.
export function filterPngRows(rgba:Uint8Array,w:number,h:number,fast=false):Uint8Array<ArrayBuffer>{
 const stride=w*4,raw=new Uint8Array((stride+1)*h);
 if(fast){
  for(let y=0;y<h;y++){
   const base=y*stride,out=y*(stride+1);
   raw[out]=1;
   for(let x=0;x<4&&x<stride;x++)raw[out+1+x]=rgba[base+x];
   for(let x=4;x<stride;x++)raw[out+1+x]=(rgba[base+x]-rgba[base+x-4])&255;
  }
  return raw;
 }
 const candidate=new Uint8Array(stride);
 for(let y=0;y<h;y++){
  const base=y*stride,out=y*(stride+1);let best=Infinity;
  for(let filter=0;filter<5;filter++){
   let score=0;
   for(let x=0;x<stride;x++){
    const a=x>=4?rgba[base+x-4]:0,b=y?rgba[base+x-stride]:0,c=y&&x>=4?rgba[base+x-stride-4]:0;
    const v=(rgba[base+x]-(filter===0?0:filter===1?a:filter===2?b:filter===3?(a+b)>>1:paethPredictor(a,b,c)))&255;
    candidate[x]=v;score+=Math.min(v,256-v);
   }
   if(score<best){best=score;raw[out]=filter;raw.set(candidate,out+1);}
   if(best===0)break;
  }
 }
 return raw;
}
export function copyPixbufArea(
 src:Pixbuf,srcX:number,srcY:number,width:number,height:number,dest:Pixbuf,destX:number,destY:number
):void{
 const srcAlpha=src.hasAlpha!==false;
 const s=src.data,d=dest.data,sw=src.width,dw=dest.width,copyBytes=width*4;
 if(srcAlpha){
  for(let y=0;y<height;y++){
   const so=((srcY+y)*sw+srcX)*4,doff=((destY+y)*dw+destX)*4;
   d.set(s.subarray(so,so+copyBytes),doff);
  }
  return;
 }
 for(let y=0;y<height;y++){
  const so=((srcY+y)*sw+srcX)*4,doff=((destY+y)*dw+destX)*4;
  d.set(s.subarray(so,so+copyBytes),doff);
  for(let q=doff+3,end=doff+copyBytes;q<end;q+=4)d[q]=0xff;
 }
}
export function compositePixbufNoScale(
 src:Pixbuf,dest:Pixbuf,destX:number,destY:number,destWidth:number,destHeight:number,
 offsetX:number,offsetY:number,nearest:boolean,overallAlpha:number
):void{
 const srcAlpha=src.hasAlpha!==false;
 const destAlpha=dest.hasAlpha!==false;
 const scalePath=!srcAlpha&&overallAlpha===255;
 const s=src.data,d=dest.data,sw=src.width,sh=src.height,dw=dest.width;
 if(scalePath&&destX-offsetX>=0&&destX-offsetX+destWidth<=sw&&destY-offsetY>=0&&destY-offsetY+destHeight<=sh){
  const copyBytes=destWidth*4;
  for(let i=0;i<destHeight;i++){
   const so=((destY+i-offsetY)*sw+(destX-offsetX))*4,doff=((destY+i)*dw+destX)*4;
   d.set(s.subarray(so,so+copyBytes),doff);
   if(destAlpha)for(let q=doff+3,end=doff+copyBytes;q<end;q+=4)d[q]=0xff;
  }
  return;
 }
 const weight=Math.floor(65536*(overallAlpha/255)+0.5);
 for(let i=0;i<destHeight;i++){
  const syRaw=destY+i-offsetY,sy=syRaw<0?0:syRaw>=sh?sh-1:syRaw;
  const sRow=sy*sw,dRow=(destY+i)*dw+destX;
  for(let j=0;j<destWidth;j++){
   const sxRaw=destX+j-offsetX,sx=sxRaw<0?0:sxRaw>=sw?sw-1:sxRaw;
   const p=(sRow+sx)*4,q=(dRow+j)*4;
   if(scalePath){
    d[q]=s[p];d[q+1]=s[p+1];d[q+2]=s[p+2];
    if(destAlpha)d[q+3]=0xff;
   }else if(nearest){
    const a0=srcAlpha?Math.trunc(s[p+3]*overallAlpha/0xff):overallAlpha;
    if(a0===0)continue;
    if(a0===255){
     d[q]=s[p];d[q+1]=s[p+1];d[q+2]=s[p+2];
     if(destAlpha)d[q+3]=0xff;
    }else if(destAlpha){
     const w0=0xff*a0,w1=(0xff-a0)*d[q+3],w=w0+w1;
     d[q]=Math.floor((w0*s[p]+w1*d[q])/w);
     d[q+1]=Math.floor((w0*s[p+1]+w1*d[q+1])/w);
     d[q+2]=Math.floor((w0*s[p+2]+w1*d[q+2])/w);
     d[q+3]=Math.floor(w/0xff);
    }else{
     const a1=0xff-a0;
     let t=a0*s[p]+a1*d[q]+0x80;d[q]=(t+(t>>>8))>>>8;
     t=a0*s[p+1]+a1*d[q+1]+0x80;d[q+1]=(t+(t>>>8))>>>8;
     t=a0*s[p+2]+a1*d[q+2]+0x80;d[q+2]=(t+(t>>>8))>>>8;
    }
   }else{
    const a=(srcAlpha?s[p+3]:0xff)*weight;
    const r=a*s[p],g=a*s[p+1],b=a*s[p+2];
    if(destAlpha){
     const w0=a-(a>>>8),w1=((0xff0000-a)>>>8)*d[q+3],w=w0+w1;
     if(w!==0){
      d[q]=Math.floor((r-Math.floor(r/256)+w1*d[q])/w);
      d[q+1]=Math.floor((g-Math.floor(g/256)+w1*d[q+1])/w);
      d[q+2]=Math.floor((b-Math.floor(b/256)+w1*d[q+2])/w);
      d[q+3]=Math.floor(w/0xff00);
     }else{
      d[q]=0;d[q+1]=0;d[q+2]=0;d[q+3]=0;
     }
    }else{
     const inv=0xff0000-a;
     d[q]=Math.floor((r+inv*d[q])/0xff0000);
     d[q+1]=Math.floor((g+inv*d[q+1])/0xff0000);
     d[q+2]=Math.floor((b+inv*d[q+2])/0xff0000);
    }
   }
  }
 }
}
export function pixbufToCairoPremul(pixbuf:Pixbuf):Uint8ClampedArray<ArrayBuffer>{
 const alpha=pixbuf.hasAlpha!==false;
 const out=new Uint8ClampedArray(pixbuf.width*pixbuf.height*4);
 const p=pixbuf.data;
 if(!alpha){
  out.set(p);
  for(let i=3;i<out.length;i+=4)out[i]=255;
  return out;
 }
 for(let i=0;i<out.length;i+=4){
  const a=p[i+3];
  if(a===255){
   out[i]=p[i];out[i+1]=p[i+1];out[i+2]=p[i+2];out[i+3]=255;
  }else if(a!==0){
   let t=p[i]*a+0x80;out[i]=((t>>8)+t)>>8;
   t=p[i+1]*a+0x80;out[i+1]=((t>>8)+t)>>8;
   t=p[i+2]*a+0x80;out[i+2]=((t>>8)+t)>>8;
   out[i+3]=a;
  }
 }
 return out;
}
