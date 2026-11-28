// Cairo 1.18.7 cairo-ft-font.c load flags and horizontal glyph metrics.
// A sized static SFNT font with the pinned FreeType renderer options.
import type {SfntFace} from './ttload.js';
import {ttLoadGlyph,ttLoadHintedGlyph,ttNominalScale,type FtOutline} from './ttgload.js';
import {TTInterpreter} from './ttinterp.js';
import {afLatinMetrics,afLoadLightGlyph,afLatinScript,type AfLatinScript,type AfLatinMetrics} from './aflatin.js';
import {ftMulFix} from './ftcalc.js';
import {afCjkSimpleLight} from './afcjkSimple.js';
import {cairoSmoothMask,type CairoGlyphMask} from './cairoMask.js';

export interface CairoFtOptions {
 pixelSize:number; // nominal device pixels, before 26.6 rounding
 antialias:number;
 hintStyle:number;
 hintMetrics:number;
 subpixelOrder:number;
 syntheticOblique?:boolean;
}
export class CairoFtFont {
 readonly size26:number;
 private readonly scale:number;
 private readonly vm?:TTInterpreter;
 private readonly light?:AfLatinMetrics;
 private readonly otherLight=new Map<string,AfLatinMetrics>();
 constructor(readonly face:SfntFace,readonly options:CairoFtOptions){
  this.size26=Math.round(options.pixelSize*64);
  this.scale=ttNominalScale(face,this.size26);
  const {antialias,hintStyle,subpixelOrder}=options;
  if(hintStyle===1)return;
  if(antialias!==1&&(hintStyle===0||hintStyle===2))this.light=afLatinMetrics(face,this.size26);
  else {
   const mode=antialias===1?2:hintStyle===4&&antialias===3?(subpixelOrder>=3?4:3):0;
   this.vm=new TTInterpreter(face);this.vm.prepare(this.size26,mode);
  }
 }
 outline(glyph:number):FtOutline{
  let light=this.light;
  // Each glyph uses the LIGHT metrics of its own autofit script; CJK and
  // uncovered glyphs (afLatinScript returns undefined) go to the CJK path.
  if(light){const script=afLatinScript(this.face,glyph);if(script&&script.tag!=='latn'){let m=this.otherLight.get(script.tag);if(!m){m=afLatinMetrics(this.face,this.size26,script);this.otherLight.set(script.tag,m);}light=m;}}
  const o=light?(afCjkSimpleLight(this.face,glyph,this.size26)??afLoadLightGlyph(this.face,glyph,light)):this.vm?ttLoadHintedGlyph(this.face,glyph,this.vm):ttLoadGlyph(this.face,glyph,this.scale);
  if(this.options.syntheticOblique)for(const p of o.points)p.x+=ftMulFix(p.y,13107);
  return o;
 }
 mask(glyph:number,phaseX:number,phaseY:number):CairoGlyphMask{
  const o=this.outline(glyph),drop=o.flags===undefined?1:o.flags&8?2:(o.flags&16?4:0)|(o.flags&32?0:1);
  return cairoSmoothMask(o,this.options.antialias,this.options.subpixelOrder,phaseX,phaseY,o.flags===undefined?Math.round(this.size26/64)<24:!!(o.flags&256),drop);
 }
 deviceAdvance(glyph:number):{x:number;y:number}{
  if(this.options.hintMetrics===1){
   const design=ttLoadGlyph(this.face,glyph).advance;
   return {x:Math.floor(design*this.options.pixelSize/this.face.unitsPerEm+0.5),y:0};
  }
  return {x:Math.floor(this.outline(glyph).advance/64+0.5),y:0};
 }
}
