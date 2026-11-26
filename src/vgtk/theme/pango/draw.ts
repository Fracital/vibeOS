// Pango 1.56.4 pangocairo-render.c: glyph-run placement and render colors.
// Cairo glyph cache phase and mask composition are delegated at the Pixman
// boundary. This module owns no browser surface or Cairo path renderer.
import type {TextColor,TextTarget} from '../textRasterizer.js';
import {CairoFtFont} from '../freetype/cairoFont.js';
import type {CairoGlyphMask} from '../freetype/cairoMask.js';
import {PangoFont,EMPTY,UNKNOWN} from './font.js';
import type {PangoLayout} from './layout.js';

/** Bind these operations to vgtk-render's Cairo/Pixman implementations. */
export interface PangoGlyphCompositor {
 solid(red:number,green:number,blue:number,alpha:number):number;
 add(dest:number,src:number):number;
 over(dest:number,src:number,maskAlpha:number):number;
 overComponentAlpha(dest:number,src:number,mask:number):number;
}
type SizedFont={ft:CairoFtFont;masks:Map<number,CairoGlyphMask>};
const phase=(x:number)=>Math.floor(4*(x+.125))-4*Math.floor(x+.125);
function color(value:string):[number,number,number]{
 // Pango hexadecimal colors use equal precision per channel.
 const h=/^#([\da-f]+)$/i.exec(value)?.[1];
 if(h&&[3,6,9,12].includes(h.length)){
  const n=h.length/3,max=16**n-1;
  return [0,1,2].map(i=>parseInt(h.slice(i*n,(i+1)*n),16)/max) as [number,number,number];
 }
 throw Error('Unsupported Pango draw color '+value);
}
export class PangoGlyphPainter {
 private readonly fonts=new WeakMap<PangoFont,Map<number,SizedFont>>();
 constructor(private readonly compositor:PangoGlyphCompositor){}
 private mask(font:PangoFont,scale:number,id:number,x:number,y:number):CairoGlyphMask{
  let sizes=this.fonts.get(font);
  if(!sizes){sizes=new Map();this.fonts.set(font,sizes);}
  let sized=sizes.get(scale);
  if(!sized){
   sized={ft:new CairoFtFont(font.match.font.face,{...font.ft.options,pixelSize:font.pixelSize*scale}),masks:new Map()};
   sizes.set(scale,sized);
  }
  const key=id*16+x*4+y;
  let mask=sized.masks.get(key);
  if(!mask){mask=sized.ft.mask(id,x,y);sized.masks.set(key,mask);}
  return mask;
 }
 draw(layout:PangoLayout,target:TextTarget,x:number,y:number,source:TextColor):void{
  const {pixels,width,height,stride,scale}=target;
  const view=new DataView(pixels.buffer,pixels.byteOffset,pixels.byteLength);
  // Reject unsupported features before touching the destination.
  for(const line of layout.lines)for(const run of line.runs){
   const s=run.style;
   if(s?.background||s?.underline&&s.underline!=='none'||s?.strikethrough)
    throw Error('Pango draw decorations require the renderer path seam');
   if(s?.foreground)color(s.foreground);
   if(run.glyphs.some(g=>g.id&UNKNOWN))throw Error('Pango unknown-glyph box draw is not implemented');
  }
  for(const line of layout.lines){
   let runX=line.logical.x;
   for(const run of line.runs){
    const s=run.style;
    const [r,g,b]=s?.foreground?color(s.foreground):[source.red,source.green,source.blue];
    // pangocairo-render.c set_color: a nonzero attribute replaces alpha,
    // rather than multiplying the existing Cairo source opacity.
    const alpha=s?.foregroundAlpha?s.foregroundAlpha/65535:s?.foreground?1:source.alpha;
    const solid=this.compositor.solid(r,g,b,alpha);
    const coverage=new Map<number,number>();
    let componentAlpha=false;
    for(const glyph of run.glyphs){
     const gx=scale*(x+(runX+glyph.xOffset)/1024);
     const gy=scale*(y+(line.baseline-(run.rise??0)+glyph.yOffset)/1024);
     runX+=glyph.width;
     if(glyph.id===EMPTY)continue;
     const m=this.mask(run.font,scale,glyph.id,phase(gx),phase(gy));
     const px=Math.floor(gx+.125)-m.originX,py=Math.floor(gy+.125)-m.originY;
     if(m.format===0&&m.componentAlpha)componentAlpha=true;
     const bytes=m.bytes;
     for(let j=Math.max(0,-py);j<Math.min(m.height,height-py);j++)
      for(let i=Math.max(0,-px);i<Math.min(m.width,width-px);i++){
       const row=j*m.stride;
       let mask:number;
       if(m.format===0){
        const p=row+i*4;
        mask=(bytes[p]|bytes[p+1]<<8|bytes[p+2]<<16|bytes[p+3]<<24)>>>0;
       }else{
        const a=m.format===3?((bytes[row+(i>>3)]&(1<<(i&7)))?255:0):bytes[row+i];
        mask=(a*0x01010101)>>>0;
       }
       if(!mask)continue;
       const at=(py+j)*stride+(px+i)*4;
       coverage.set(at,this.compositor.add(coverage.get(at)??0,mask));
      }
    }
    // Nonoverlapping glyphs and the native ADD mask path agree; in the
    // overlapping case coverage is accumulated before applying OVER.
    for(const [at,mask] of coverage){
     const dst=view.getUint32(at,true);
     view.setUint32(at,componentAlpha?this.compositor.overComponentAlpha(dst,solid,mask):this.compositor.over(dst,solid,mask>>>24),true);
    }
   }
  }
 }
}
