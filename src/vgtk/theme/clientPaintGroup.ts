// A client is composed in device pixels before the window manager applies
// its antialiased frame clip. Cairo/Pixman ARGB32 words use BGRA byte order.
import {cairoSolidArgb32} from './cairo/cairoColor';
import {combine32,PixmanOperator} from './cairo/pixmanCombine32';

export interface ClientPaintRect {x:number;y:number;width:number;height:number}
export type ClientPaintLayer =
 | {kind:'solid';rect:ClientPaintRect;rgba:readonly [number,number,number,number];clip?:ClientPaintRect}
 | {kind:'raster';rect:ClientPaintRect;pixels:Uint8Array;stride:number;clip?:ClientPaintRect};

// Producers publish only complete snapshots. Unsupported paint returns undefined
// rather than a partially painted client. The WM owns frame-generation tokens.
export interface CompleteClientPaintSnapshot {
 readonly width:number;readonly height:number;readonly scale:number;
 readonly layers:readonly ClientPaintLayer[];
}

function checkRect(r:ClientPaintRect):void {
 if(![r.x,r.y,r.width,r.height,r.x+r.width,r.y+r.height].every(Number.isSafeInteger)||r.width<0||r.height<0)
  throw new RangeError('Invalid client paint rectangle');
}
export class ClientPaintGroup {
 private readonly words:Uint32Array;
 constructor(readonly width:number,readonly height:number){
  checkRect({x:0,y:0,width,height});
  if(!width||!height||width*height>16777216)throw new RangeError('Invalid client surface size');
  this.words=new Uint32Array(width*height);
 }
 compose(layers:readonly ClientPaintLayer[]):void {
  // Validate the whole snapshot before touching the last valid surface.
  for(const layer of layers){
   checkRect(layer.rect);if(layer.clip)checkRect(layer.clip);
   if(layer.kind==='solid'){
    if(layer.rgba.length!==4||!layer.rgba.every(v=>Number.isFinite(v)&&v>=0&&v<=1))throw new RangeError('Invalid solid color');
   }else if(!Number.isSafeInteger(layer.stride)||layer.stride<layer.rect.width*4||layer.pixels.byteLength<layer.stride*layer.rect.height)
    throw new RangeError('Invalid raster layer stride or size');
  }
  this.words.fill(0);
  for(const layer of layers){
   const r=layer.rect,c=layer.clip??r;
   const l=Math.max(0,r.x,c.x),t=Math.max(0,r.y,c.y),rr=Math.min(this.width,r.x+r.width,c.x+c.width),b=Math.min(this.height,r.y+r.height,c.y+c.height);
   if(rr<=l||b<=t)continue;
   const solid=layer.kind==='solid'?cairoSolidArgb32(...layer.rgba):undefined;
   const data=layer.kind==='raster'?new DataView(layer.pixels.buffer,layer.pixels.byteOffset,layer.pixels.byteLength):undefined;
   for(let y=t;y<b;y++){
    let dst=y*this.width+l;
    if(solid!==undefined&&(solid>>>24)===255){this.words.fill(solid,dst,dst+rr-l);continue;}
    let src=layer.kind==='raster'?(y-r.y)*layer.stride+(l-r.x)*4:0;
    for(let x=l;x<rr;x++,dst++,src+=4){
     const s=solid??data!.getUint32(src,true),a=s>>>24;
     if(a===255)this.words[dst]=s;
     else if(a)this.words[dst]=combine32(PixmanOperator.OVER,this.words[dst],s);
    }
   }
  }
 }
 readPixels():Uint8Array {
  const bytes=new Uint8Array(this.words.length*4),view=new DataView(bytes.buffer);
  for(let i=0;i<this.words.length;i++)view.setUint32(i*4,this.words[i],true);
  return bytes;
 }
 present(canvas:HTMLCanvasElement,scale:number):void {
  if(!Number.isFinite(scale)||scale<=0)throw new RangeError('Invalid client device scale');
  const rgba=new Uint8ClampedArray(this.words.length*4);
  for(let i=0;i<this.words.length;i++){
   const v=this.words[i],a=v>>>24,j=i*4,factor=a===0?0:255/a;
   rgba[j]=Math.round(((v>>>16)&255)*factor);rgba[j+1]=Math.round(((v>>>8)&255)*factor);rgba[j+2]=Math.round((v&255)*factor);rgba[j+3]=a;
  }
  if(canvas.width!==this.width)canvas.width=this.width;
  if(canvas.height!==this.height)canvas.height=this.height;
  canvas.style.width=this.width/scale+'px';canvas.style.height=this.height/scale+'px';
  const context=canvas.getContext('2d',{alpha:true});
  if(!context)throw new Error('Client paint group canvas unavailable');
  context.putImageData(new ImageData(rgba,this.width,this.height),0,0);
 }
}
