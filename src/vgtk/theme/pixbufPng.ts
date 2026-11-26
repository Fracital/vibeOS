// GdkPixbuf's io-png.c save path: 8-bit RGBA, sBIT, adaptive PNG row
// filters, zlib IDAT, no invented density/profile/text metadata.
import {scalePixbuf} from './pixops';
import type {Pixbuf} from './pixbufPaint';
import type {RootScreenshot} from '../platform/rootWindow';
export type {RootScreenshot} from '../platform/rootWindow';
export function validateRootScreenshot(image:RootScreenshot):void{
 if(!Number.isSafeInteger(image.width)||!Number.isSafeInteger(image.height)||image.width<1||image.height<1||
  image.width*image.height>0x1fffffff||!(image.rgba instanceof Uint8Array)||image.rgba.length!==image.width*image.height*4||
  typeof image.displayName!=='string'||!image.displayName)throw Error('Invalid GDK root backing');
}
const crcTable=new Uint32Array(256);
for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;crcTable[n]=c;}
function chunk(type:string,data:Uint8Array):Uint8Array<ArrayBuffer>{
 const result=new Uint8Array(data.length+12),view=new DataView(result.buffer);view.setUint32(0,data.length);
 for(let i=0;i<4;i++)result[4+i]=type.charCodeAt(i);result.set(data,8);
 let c=0xffffffff;for(let i=4;i<result.length-4;i++)c=crcTable[(c^result[i])&255]^(c>>>8);
 view.setUint32(result.length-4,(c^0xffffffff)>>>0);return result;
}
function paeth(a:number,b:number,c:number):number{
 const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);
 return pa<=pb&&pa<=pc?a:pb<=pc?b:c;
}
function filteredRows(rgba:Uint8Array,w:number,h:number):Uint8Array<ArrayBuffer>{
 const stride=w*4,raw=new Uint8Array((stride+1)*h),candidate=new Uint8Array(stride);
 // libpng chooses the first minimum sum of signed-byte magnitudes,
 // trying None, Sub, Up, Average, Paeth in that order.
 for(let y=0;y<h;y++){
  const base=y*stride,out=y*(stride+1);let best=Infinity;
  for(let filter=0;filter<5;filter++){
   let score=0;
   for(let x=0;x<stride;x++){
    const a=x>=4?rgba[base+x-4]:0,b=y?rgba[base+x-stride]:0,c=y&&x>=4?rgba[base+x-stride-4]:0;
    const v=(rgba[base+x]-(filter===0?0:filter===1?a:filter===2?b:filter===3?(a+b)>>1:paeth(a,b,c)))&255;
    candidate[x]=v;score+=Math.min(v,256-v);
   }
   if(score<best){best=score;raw[out]=filter;raw.set(candidate,out+1);}
   if(best===0)break;
  }
 }
 return raw;
}
export async function encodeScaledRootPng(image:RootScreenshot,width:number,height:number):Promise<Uint8Array<ArrayBuffer>>{
 validateRootScreenshot(image);
 const scaled=scalePixbuf({width:image.width,height:image.height,data:image.rgba,hasAlpha:true},width,height,'bilinear');
 return encodePixbufPng(scaled);
}
export async function encodePixbufPng(pixbuf:Pixbuf):Promise<Uint8Array<ArrayBuffer>>{
 const {width,height,data}=pixbuf;
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||data.length!==width*height*4)throw Error('Invalid pixbuf PNG');
 const raw=filteredRows(data,width,height);
 const compressed=new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
 const header=new Uint8Array(13),view=new DataView(header.buffer);view.setUint32(0,width);view.setUint32(4,height);header[8]=8;header[9]=6;
 const chunks=[Uint8Array.of(137,80,78,71,13,10,26,10),chunk('IHDR',header),chunk('sBIT',Uint8Array.of(8,8,8,8))];
 for(let i=0;i<compressed.length;i+=8192)chunks.push(chunk('IDAT',compressed.subarray(i,i+8192)));
 chunks.push(chunk('IEND',new Uint8Array()));
 const png=new Uint8Array(chunks.reduce((n,c)=>n+c.length,0));let at=0;for(const c of chunks){png.set(c,at);at+=c.length;}return png;
}
