// Pango 1.56.4 pangocairo-render.c: glyph-run placement and render colors.
// Cairo glyph cache phase and mask composition are delegated at the Pixman
// boundary. This module owns no browser surface or Cairo path renderer.
import type {TextColor,TextTarget} from '../textRasterizer.js';
import {ttLoadGlyph} from '../freetype/ttgload.js';
import {ftOutlineGetCBox} from '../freetype/ftoutln.js';
import {CairoFtFont} from '../freetype/cairoFont.js';
import type {CairoGlyphMask} from '../freetype/cairoMask.js';
import {PangoFont,EMPTY,UNKNOWN} from './font.js';
import {hexbox,type PangoLayout} from './layout.js';
import {boxLabel} from './ignorables.js';
import {attributeColor,LineDecorations,rectangle,type PaintColor,type Point} from './decorations.js';

/** Bind these operations to vgtk-render's Cairo/Pixman implementations. */
export interface PangoGlyphCompositor {
 solid(red:number,green:number,blue:number,alpha:number):number;
 add(dest:number,src:number):number;
 over(dest:number,src:number,maskAlpha:number):number;
 overComponentAlpha(dest:number,src:number,mask:number):number;
 /** Cairo winding path fill on the existing premultiplied target. */
 fillPath?(target:TextTarget,paths:readonly (readonly Point[])[],color:PaintColor,antialias:number):void;
 /** Native cairo_arc followed by fill for visible space dots. */
 fillCircle?(target:TextTarget,x:number,y:number,radius:number,color:PaintColor,antialias:number):void;
 strokePath?(target:TextTarget,paths:readonly (readonly Point[])[],color:PaintColor,antialias:number,lineWidth:number):void;
}
type SizedFont={ft:CairoFtFont;metricsFt:CairoFtFont;masks:Map<number,CairoGlyphMask>;bounds:Map<number,readonly number[]>};
const phase=(x:number)=>Math.floor(4*(x+.125))-4*Math.floor(x+.125);
export class PangoGlyphPainter {
 private readonly fonts=new WeakMap<PangoFont,Map<number,SizedFont>>();
 constructor(private readonly compositor:PangoGlyphCompositor){}
 private sized(font:PangoFont,scale:number):SizedFont{
  let sizes=this.fonts.get(font);
  if(!sizes){sizes=new Map();this.fonts.set(font,sizes);}
  let sized=sizes.get(scale);
  if(!sized){
   const ft=new CairoFtFont(font.match.font.face,{...font.ft.options,pixelSize:font.pixelSize*scale});
   sized={ft,metricsFt:font.match.syntheticOblique?new CairoFtFont(font.match.font.face,{...ft.options,syntheticOblique:false}):ft,masks:new Map(),bounds:new Map()};
   sizes.set(scale,sized);
  }
  return sized;
 }
 private mask(font:PangoFont,scale:number,id:number,x:number,y:number):CairoGlyphMask{
  const sized=this.sized(font,scale);
  const key=id*16+x*4+y;
  let mask=sized.masks.get(key);
  if(!mask){mask=sized.ft.mask(id,x,y);sized.masks.set(key,mask);}
  return mask;
 }
 // cairo-scaled-font.c: glyph-device extents are computed using the
 // phase-zero metric bbox, and rounded glyph positions for image surfaces.
 private bounds(font:PangoFont,scale:number,id:number):readonly number[]{
  const sized=this.sized(font,scale);let b=sized.bounds.get(id);if(b)return b;
  const f=font.match.font.face,raw=font.options.hintMetrics===1;
  const outline=raw?ttLoadGlyph(f,id):sized.metricsFt.outline(id);
  const {xMin,xMax,yMin,yMax}=ftOutlineGetCBox(outline.points);
  const factor=raw?font.pixelSize*scale/f.unitsPerEm:1/64;
  let l=xMin*factor,r=xMax*factor,t=-yMax*factor,d=-yMin*factor;
  if(!raw){l=Math.floor(l);r=Math.ceil(r);t=Math.floor(t);d=Math.ceil(d);}
  if(font.match.syntheticOblique){l-=.2*d;r-=.2*t;}
  b=[l,t,r,d];sized.bounds.set(id,b);return b;
 }
 private glyphBatch(font:PangoFont,glyphs:readonly {id:number;gx:number;gy:number}[],target:TextTarget,solid:number):void{
  const {pixels,width,height,stride,scale}=target;
  const view=new DataView(pixels.buffer,pixels.byteOffset,pixels.byteLength);
    const coverage=new Map<number,number>(),layers:{at:number;mask:number}[]=[];
    let componentAlpha=false,overlap=false;
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
    for(const {id,gx,gy} of glyphs){
     const [l,t,r,b]=this.bounds(font,scale,id);
     const rx=Math.round(gx),ry=Math.round(gy),x1=rx+l,x2=rx+r,y1=ry+t,y2=ry+b;
     if(x1!==x2&&y1!==y2&&x2>left&&x1<right&&y2>top&&y1<bottom)overlap=true;
     left=Math.min(left,x1);top=Math.min(top,y1);right=Math.max(right,x2);bottom=Math.max(bottom,y2);
     const m=this.mask(font,scale,id,phase(gx),phase(gy));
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
       layers.push({at,mask});
       coverage.set(at,this.compositor.add(coverage.get(at)??0,mask));
      }
    }
    // Nonoverlapping glyphs and the native ADD mask path agree; in the
    // overlapping case coverage is accumulated before applying OVER.
    for(const {at,mask} of overlap?Array.from(coverage,([at,mask])=>({at,mask})):layers){
     const yy=Math.floor(at/stride),xx=(at-yy*stride)/4;
     if(overlap&&(xx<Math.floor(left)||xx>=Math.ceil(right)||yy<Math.floor(top)||yy>=Math.ceil(bottom)))continue;
     const dst=view.getUint32(at,true);
     view.setUint32(at,componentAlpha?this.compositor.overComponentAlpha(dst,solid,mask):this.compositor.over(dst,solid,mask>>>24),true);
    }
 }
 // pangocairo-render.c _pango_cairo_renderer_draw_unknown_glyph.
 // Hex-box metrics are already shared with missing-glyph layout extents.
 private unknown(layout:PangoLayout,font:PangoFont,cp:number,advance:number,x:number,y:number,target:TextTarget,color:PaintColor):void{
  if(cp===0x20)return;
  const h=hexbox(layout.map,font),p=h.pad;
  if(cp===0x2423||/\p{Zs}/u.test(String.fromCodePoint(cp))){
   if(!this.compositor.fillCircle)throw Error('Pango visible space requires Cairo circle seam');
   this.compositor.fillCircle(target,x+advance*.5,y+h.descent-h.height*.5,1.5*p,color,0);return;
  }
  if(cp===9){
   const offset=.2*advance,al=advance-2*offset,tl=Math.min(h.digitWidth,.75*al),tw2=2.5*p,lw2=.5*p,a=x+offset,b=y+h.descent-h.height*.5;
   if(!this.compositor.fillPath)throw Error('Pango tab requires Cairo fill seam');
   this.compositor.fillPath(target,[[[a-lw2,b-tw2],[a+lw2,b-tw2],[a+lw2,b-lw2],[a+al-tl,b-lw2],[a+al-tl,b-tw2],[a+al,b],[a+al-tl,b+tw2],[a+al-tl,b+lw2],[a+lw2,b+lw2],[a+lw2,b+tw2],[a-lw2,b+tw2]]],color,0);return;
  }
  // pangocairo-render.c draws paragraph separators as a bent arrow.
  if(cp===10||cp===0x2028||cp===0x2029){
   const offset=.2*advance,al=advance-2*offset,tl=Math.min(h.digitWidth,.75*al),ah=al-.5*tl,tw2=2.5*p,lw2=.5*p;
   const a=x+offset,b=y-(h.height-al)/2;
   if(!this.compositor.fillPath)throw Error('Pango separator requires Cairo fill seam');
   this.compositor.fillPath(target,[[[a,b],[a+tl,b-tw2],[a+tl,b-lw2],[a+al-lw2,b-lw2],[a+al-lw2,b-ah],[a+al+lw2,b-ah],[a+al+lw2,b+lw2],[a+tl,b+lw2],[a+tl,b+tw2]]],color,0);
   return;
  }
  const {label:digits,rows,cols}=boxLabel(cp);
  const width=3*p+cols*(h.digitWidth+p);
  const lsb=Math.floor((advance-width)*.5/p)*p;
  const fx=x+lsb+1.5*p,fy=y+h.descent-h.height+p*.5,fw=width-p,fh=h.height-p;
  // Cairo stroke of the rectangular frame: fixed centerline, miter join,
  // line width pad. A pre-expanded fill rounds at a different stage.
  if(!this.compositor.strokePath)throw Error("Pango hex frame requires Cairo stroke seam");
  this.compositor.strokePath(target,[rectangle(fx,fy,fw,fh)],color,0,p);
  const solid=this.compositor.solid(...color),scale=target.scale;
  for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
   const c=digits.charCodeAt(row*cols+col);if(!c)continue;
   const id=h.font.match.font.cmap.charIndex(c);
   const gx=x+lsb+3*p+col*(h.digitWidth+p),gy=y+h.descent-2*p-(2-rows)*h.digitHeight/2-(rows-1-row)*(h.digitHeight+p);
   this.glyphBatch(h.font,[{id,gx:gx*scale,gy:gy*scale}],target,solid);
  }
 }
 draw(layout:PangoLayout,target:TextTarget,x:number,y:number,source:TextColor):void{
  const {scale}=target;
  // Reject unsupported features before touching the destination.
  for(const line of layout.lines)for(const run of line.runs){
   const s=run.style;
   if((s?.background||s?.underline&&s.underline!=='none'||s?.strikethrough||s?.overline==='single')&&!this.compositor.fillPath)
    throw Error('Pango draw decorations require the renderer path seam');
   for(const v of [s?.foreground,s?.background,s?.underlineColor,s?.overlineColor,s?.strikethroughColor])if(v)attributeColor(v,undefined,source);
   if(run.glyphs.some(g=>g.id&UNKNOWN)&&!this.compositor.strokePath)throw Error('Pango unknown-glyph box requires the renderer path seam');
  }
  for(const line of layout.lines){
   let runX=line.logical.x;
   const decorations=new LineDecorations(line,x,y,source,(paths,color)=>this.compositor.fillPath!(target,paths,color,0));
   for(const run of line.runs){
    const s=run.style;
    const startX=runX,widthUnits=run.glyphs.reduce((a,g)=>a+g.width,0);
    decorations.prepare(run,startX,widthUnits);
    const solid=this.compositor.solid(...attributeColor(s?.foreground,s?.foregroundAlpha,source));
    const color=attributeColor(s?.foreground,s?.foregroundAlpha,source),glyphs:{id:number;gx:number;gy:number}[]=[];
    for(const glyph of run.glyphs){
     const gx=x+(runX+glyph.xOffset)/1024,gy=y+(line.baseline-(run.rise??0)+glyph.yOffset)/1024;
     runX+=glyph.width;
     if(glyph.id===EMPTY||run.font.zero)continue;
     if(glyph.id&UNKNOWN)this.unknown(layout,run.font,glyph.id&~UNKNOWN,glyph.width/1024,gx,gy,target,color);
     else glyphs.push({id:glyph.id,gx:gx*scale,gy:gy*scale});
    }
    this.glyphBatch(run.font,glyphs,target,solid);
    decorations.finish(run,startX,widthUnits);
   }
   decorations.done();
  }
 }
}
