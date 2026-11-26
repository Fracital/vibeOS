// Pango 1.56.4 pangofc-font.c / pangocairo-font.c font metrics.
import {parseFontDescription,type PangoFontDescription} from '../fontDescription.js';
import {FcFontSet,type FcMatch} from '../fontconfig/fontSet.js';
import {CairoFtFont} from '../freetype/cairoFont.js';
import {ttLoadGlyph} from '../freetype/ttgload.js';
import {OpenTypeShaper} from '../harfbuzz/otShape.js';
import type {TextFontOptions,TextRectangle} from '../textRasterizer.js';

export const SCALE=1024;
export const roundUnits=(v:number)=>Math.floor((v+512)/1024)*1024;
export const floorUnits=(v:number)=>Math.floor(v/1024)*1024;
export const ceilUnits=(v:number)=>Math.ceil(v/1024)*1024;
export const UNKNOWN=0x10000000, EMPTY=0x0fffffff;
export const zeroRect=():TextRectangle=>({x:0,y:0,width:0,height:0});
export type FontContextMetrics={ascent:number;descent:number;height:number};
export class PangoFont {
 readonly pixelSize:number;readonly scale:number;readonly hinted:boolean;
 readonly logical:TextRectangle;readonly context:FontContextMetrics;
 readonly shaper:OpenTypeShaper;
 readonly ft:CairoFtFont;
 private readonly metricsFt:CairoFtFont;
 private readonly inkCache=new Map<number,TextRectangle>();
 constructor(readonly match:FcMatch,readonly desc:PangoFontDescription,readonly options:TextFontOptions){
  this.pixelSize=desc.absolute?desc.size:desc.size*options.dpi/72;
  this.scale=Math.trunc(this.pixelSize*SCALE);
  this.hinted=options.hintMetrics!==1;
  const face=match.font.face,os2=face.table('OS/2');
  const typo=!!(os2.u16(62)&128);
  const scaled=(x:number)=>Math.floor(x*this.pixelSize*SCALE/face.unitsPerEm+0.5);
  const a=scaled(typo?face.typoAscender:face.ascender),d=-scaled(typo?face.typoDescender:face.descender);
  const gap=scaled(typo?face.typoLineGap:face.lineGap);
  const asc=this.hinted?ceilUnits(a):a,des=this.hinted?ceilUnits(d):d;
  this.context={ascent:asc,descent:des,height:this.hinted?ceilUnits(a+d+gap):a+d+gap};
  this.logical={x:0,y:-asc,width:0,height:asc+des};
  this.shaper=new OpenTypeShaper(face);
  this.ft=new CairoFtFont(face,{pixelSize:this.pixelSize,antialias:options.antialias,hintStyle:options.hintStyle,hintMetrics:options.hintMetrics,subpixelOrder:options.subpixelOrder,syntheticOblique:match.syntheticOblique});
  this.metricsFt=match.syntheticOblique?new CairoFtFont(face,{...this.ft.options,syntheticOblique:false}):this.ft;
 }
 ink(glyph:number):TextRectangle{
  if(glyph===EMPTY)return zeroRect();
  let out=this.inkCache.get(glyph);if(out)return out;
  const face=this.match.font.face;
  const points=this.hinted?this.metricsFt.outline(glyph).points:ttLoadGlyph(face,glyph).points;
  if(!points.length)out=zeroRect();
  else {
   const minX=Math.min(...points.map(p=>p.x)),maxX=Math.max(...points.map(p=>p.x));
   const minY=Math.min(...points.map(p=>p.y)),maxY=Math.max(...points.map(p=>p.y));
   if(this.hinted){
    const x=floorUnits(minX*16),y=floorUnits(-maxY*16);
    out={x,y,width:ceilUnits(maxX*16)-x,height:ceilUnits(-minY*16)-y};
   }else {
    const f=this.pixelSize*SCALE/face.unitsPerEm;
    out={x:Math.round(minX*f),y:Math.round(-maxY*f),width:Math.round((maxX-minX)*f),height:Math.round((maxY-minY)*f)};
   }
  }
  if(this.match.syntheticOblique&&out.width&&out.height){
   const x=Math.round(out.x-0.2*(out.y+out.height)),width=Math.round(out.width+0.2*out.height);
   out={...out,x,width};
  }
  this.inkCache.set(glyph,out);return out;
 }
}
export class PangoFontMap {
 private readonly fonts=new Map<string,PangoFont>();
 constructor(readonly fc:FcFontSet){}
 load(options:TextFontOptions,desc=parseFontDescription(options.description),cps:readonly number[]=[]):PangoFont{
  const match=this.fc.match(desc,cps);
  const key=JSON.stringify([match.font.file,match.syntheticOblique,desc.size,desc.absolute,options.dpi,options.antialias,options.hintStyle,options.hintMetrics,options.subpixelOrder]);
  let f=this.fonts.get(key);
  if(!f){f=new PangoFont(match,desc,options);this.fonts.set(key,f);}
  return f;
 }
}
