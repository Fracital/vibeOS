// Pango 1.56.4 pangofc-font.c / pangocairo-font.c font metrics.
import type {PangoFontDescription} from '../fontDescription.js';
import {layoutDescription} from './fontDescription.js';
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
 /** get_scaled_size rounds to 0 Pango units: cairo-ft has a zero matrix,
  * so every extent, advance and metric is 0 and nothing is drawn. */
 readonly zero:boolean;
 private readonly sizedFt?:CairoFtFont;
 private readonly metricsFt?:CairoFtFont;
 get ft():CairoFtFont{if(!this.sizedFt)throw Error('Zero-size Pango font has no scaled face');return this.sizedFt;}
 private readonly inkCache=new Map<number,TextRectangle>();
 constructor(readonly match:FcMatch,readonly desc:PangoFontDescription,readonly options:TextFontOptions){
  this.pixelSize=desc.absolute?desc.size:desc.size*options.dpi/72;
  this.scale=Math.trunc(this.pixelSize*SCALE);
  this.hinted=options.hintMetrics!==1;
  this.zero=Math.trunc(.5+this.pixelSize*SCALE)===0;
  const face=match.font.face,os2=face.table('OS/2');
  const typo=!!(os2.u16(62)&128);
  const scaled=(x:number)=>Math.floor(x*Math.round(this.pixelSize*SCALE)/face.unitsPerEm+0.5);
  const a=scaled(typo?face.typoAscender:face.ascender),d=-scaled(typo?face.typoDescender:face.descender);
  const gap=scaled(typo?face.typoLineGap:face.lineGap);
  const asc=this.hinted?ceilUnits(a):a,des=this.hinted?ceilUnits(d):d;
  this.context={ascent:asc,descent:des,height:this.hinted?ceilUnits(a+d+gap):a+d+gap};
  this.logical={x:0,y:-asc,width:0,height:asc+des};
  this.shaper=new OpenTypeShaper(face);
  if(this.zero){this.context={ascent:0,descent:0,height:0};this.logical=zeroRect();return;}
  this.sizedFt=new CairoFtFont(face,{pixelSize:this.pixelSize,antialias:options.antialias,hintStyle:options.hintStyle,hintMetrics:options.hintMetrics,subpixelOrder:options.subpixelOrder,syntheticOblique:match.syntheticOblique});
  this.metricsFt=match.syntheticOblique?new CairoFtFont(face,{...this.sizedFt.options,syntheticOblique:false}):this.sizedFt;
 }
 decorationMetrics(){
  const face=this.match.font.face,post=face.table('post'),os2=face.table('OS/2'),scale=Math.round(this.pixelSize*1024)/face.unitsPerEm;
  const hint=this.hinted?ceilUnits:(v:number)=>v;
  const metric=(v:number,fallback:number)=>hint(Math.round(v*scale)||fallback);
  return {underlineThickness:metric(post.i16(10),1024),underlinePosition:metric(post.i16(8),-1024),
   strikeThickness:metric(os2.i16(26),1024),strikePosition:metric(os2.i16(28),Math.trunc(this.context.ascent/2))};
 }
 ink(glyph:number):TextRectangle{
  if(glyph===EMPTY||this.zero)return zeroRect();
  let out=this.inkCache.get(glyph);if(out)return out;
  const face=this.match.font.face;
  const points=this.hinted?this.metricsFt!.outline(glyph).points:ttLoadGlyph(face,glyph).points;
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
 // PangoFcFontMap retains up to 256 fontsets; their referenced fonts
 // own the language-specific metrics cache, including recursive entries.
 private readonly fontsets=new Map<string,Set<string>>();
 private readonly metricRefs=new Map<string,number>();
 readonly derivedMetrics=new Map<string,Map<string,number>>();
 metricRecursion=false;
 private metricKey(options:TextFontOptions,desc:PangoFontDescription,match:FcMatch):string{
  const size=Math.round((desc.absolute?desc.size:desc.size*options.dpi/72)*1024);
  return JSON.stringify([match.font.file,match.font.index,match.syntheticOblique,match.syntheticBold,size,options.dpi,options.antialias,options.hintStyle,options.hintMetrics,options.subpixelOrder]);
 }
 metricFontKey(font:PangoFont):string{return this.metricKey(font.options,font.desc,font.match);}
 private touchFontset(options:TextFontOptions,desc:PangoFontDescription,match:FcMatch){
  const size=Math.round((desc.absolute?desc.size:desc.size*options.dpi/72)*1024);
  const key=JSON.stringify([desc.families.map(x=>x.toLowerCase()),desc.weight,desc.style,desc.stretch,size,options.dpi,options.language.toLowerCase(),options.antialias,options.hintStyle,options.hintMetrics,options.subpixelOrder]);
  let set=this.fontsets.get(key);
  if(set)this.fontsets.delete(key);
  else set=new Set();
  this.fontsets.set(key,set);
  const fontKey=this.metricKey(options,desc,match);
  if(!set.has(fontKey)){set.add(fontKey);this.metricRefs.set(fontKey,(this.metricRefs.get(fontKey)??0)+1);}
  if(this.fontsets.size>256){
   const oldest=this.fontsets.keys().next().value!;
   for(const f of this.fontsets.get(oldest)!){
    const refs=this.metricRefs.get(f)!-1;
    if(refs)this.metricRefs.set(f,refs);
    else{this.metricRefs.delete(f);this.derivedMetrics.delete(f);}
   }
   this.fontsets.delete(oldest);
  }
 }
 constructor(readonly fc:FcFontSet){}
 load(options:TextFontOptions,desc=layoutDescription(options.description),cps:readonly number[]=[]):PangoFont{
  const match=this.fc.match(desc,cps);
  this.touchFontset(options,desc,match);
  const key=JSON.stringify([match.font.file,match.syntheticOblique,desc.size,desc.absolute,options.dpi,options.antialias,options.hintStyle,options.hintMetrics,options.subpixelOrder]);
  let f=this.fonts.get(key);
  if(!f){f=new PangoFont(match,desc,options);this.fonts.set(key,f);}
  return f;
 }
}
