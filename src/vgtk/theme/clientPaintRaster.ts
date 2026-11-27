// Renderer-owned raster registration. No canvas readback is used.
type RawPaint={width:number;height:number;pixels:Uint8Array};
const rawPaint=new WeakMap<HTMLCanvasElement,RawPaint>();
export const activeClientRoots=new WeakSet<HTMLElement>();
export function needsClientRaster(node:HTMLElement):boolean{
 for(let n:HTMLElement|null=node;n;n=n.parentElement)if(activeClientRoots.has(n))return true;
 return false;
}
export function getClientRaster(canvas:HTMLCanvasElement):RawPaint|undefined{return rawPaint.get(canvas);}
export function publishClientRaster(canvas:HTMLCanvasElement,width:number,height:number,pixels:Uint8Array):void{
 if(width!==canvas.width||height!==canvas.height||pixels.length!==width*height*4)throw Error('Invalid client raster');
 rawPaint.set(canvas,{width,height,pixels:pixels.slice()});
 canvas.dispatchEvent(new Event('vgtk:client-raster',{bubbles:true}));
}
export function clearClientRaster(canvas:HTMLCanvasElement):void{
 if(rawPaint.delete(canvas))canvas.dispatchEvent(new Event('vgtk:client-raster',{bubbles:true}));
}
// Cairo image data uses premultiplied BGRA, not straight RGBA.
export function clientRasterFromRgba(rgba:Uint8Array|Uint8ClampedArray):Uint8Array{
 if(rgba.length%4)throw Error('Invalid RGBA raster');
 const raw=new Uint8Array(rgba.length);
 for(let i=0;i<rgba.length;i+=4){
  const a=rgba[i+3];
  const mul=(v:number)=>{const t=v*a+128;return (t+(t>>8))>>8;};
  raw[i]=mul(rgba[i+2]);raw[i+1]=mul(rgba[i+1]);raw[i+2]=mul(rgba[i]);raw[i+3]=a;
 }
 return raw;
}
export function publishClientRgba(canvas:HTMLCanvasElement,rgba:Uint8Array|Uint8ClampedArray):void{
 if(needsClientRaster(canvas))publishClientRaster(canvas,canvas.width,canvas.height,clientRasterFromRgba(rgba));
}
