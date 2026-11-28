// Pango 1.56.4 itemization, shaping and layout extents in Pango units.
import type {PangoFontDescription} from '../fontDescription.js';
import {layoutDescription,metricsDescription} from './fontDescription.js';
import {paragraphLevels,visualOrder} from '../fribidi/bidi.js';
import type {TextFontOptions,TextLayoutOptions,TextLayoutMetrics,TextRectangle} from '../textRasterizer.js';
import {ttLoadGlyph} from '../freetype/ttgload.js';
import {ftOutlineGetCBox} from '../freetype/ftoutln.js';
import {spaceRuns,expandTabs,trimSpacing} from './tabs.js';
import {ignorable,ignorableNames,boxLabel} from './ignorables.js';
import {justifyRuns} from './justify.js';
import {breakOpportunities} from './breaks.js';
import type {PangoLayoutOptions} from './layoutOptions.js';
import {ellipsizeRuns} from './ellipsize.js';
import {parseMarkup,styledDescription,type MarkupStyle,type MarkupSpan} from './markup.js';
import {PangoFontMap,PangoFont,UNKNOWN,EMPTY,zeroRect,roundUnits,ceilUnits} from './font.js';
const encoder=new TextEncoder();
type Character={cp:number;text:string;start:number;end:number;script:string;level:number;emoji:boolean;style?:MarkupStyle};
export type PangoGlyph={id:number;cluster:number;width:number;xOffset:number;yOffset:number};
export type PangoRun={start:number;length:number;level:number;flags:number;font:PangoFont;glyphs:PangoGlyph[];style?:MarkupStyle;rise?:number;logical?:TextRectangle;glyphInk?:TextRectangle};
export type PangoLine={start:number;length:number;baseline:number;direction:number;ink:TextRectangle;logical:TextRectangle;runs:PangoRun[]};
const script=(s:string):string=>{
 for(const [name,re] of [['Latn',/\p{Script=Latin}/u],['Hebr',/\p{Script=Hebrew}/u],['Arab',/\p{Script=Arabic}/u],['Deva',/\p{Script=Devanagari}/u],['Hani',/\p{Script=Han}/u],['Grek',/\p{Script=Greek}/u],['Cyrl',/\p{Script=Cyrillic}/u]] as const)if(re.test(s))return name;
 return 'Zyyy';
};
const contextDirection=(options:TextFontOptions):0|1=>options.direction===1||options.direction===5||options.direction===2?1:0;
function chars(text:string,offset:number,options:TextFontOptions,autoDir=true,fallback:0|1=contextDirection(options)):{list:Character[];base:number}{
 const parts=[...text],levels=paragraphLevels(parts.map(c=>c.codePointAt(0)!),autoDir?'auto':contextDirection(options),fallback);
 const list:Character[]=[];let pos=offset;
 for(let i=0;i<parts.length;i++){
  const text=parts[i],cp=text.codePointAt(0)!,end=pos+encoder.encode(text).length;
  list.push({cp,text,start:pos,end,script:script(text),level:levels.levels[i],emoji:/\p{Emoji_Presentation}/u.test(text)});pos=end;
 }
 let current=list.find(c=>c.script!=='Zyyy')?.script??'Latn';
 for(const c of list){if(c.script==='Zyyy')c.script=current;else current=c.script;}
 return {list,base:levels.base};
}
type HexBox={font:PangoFont;pad:number;digitWidth:number;digitHeight:number;height:number;descent:number};
const hexes=new WeakMap<PangoFont,HexBox>();
export function hexbox(map:PangoFontMap,f:PangoFont):HexBox{
 let h=hexes.get(f);if(h)return h;
 const matrixSize=Math.round(f.pixelSize*1024)/1024,px=matrixSize/2.2,mini=f.hinted?Math.ceil(px-1e-5):px;
 const font=map.load(f.options,{...f.desc,families:['monospace'],size:Math.round(mini*1024)/1024,absolute:true});
 let w=0,ht=0;for(const c of '0123456789ABCDEF'){
  const id=font.match.font.cmap.charIndex(c.codePointAt(0)!);
  if(f.hinted){const r=font.ink(id);w=Math.max(w,r.width/1024);ht=Math.max(ht,r.height/1024);}
  else{
   const face=font.match.font.face,b=ftOutlineGetCBox(ttLoadGlyph(face,id).points),scale=font.pixelSize/face.unitsPerEm;
   w=Math.max(w,(b.xMax-b.xMin)*scale);ht=Math.max(ht,(b.yMax-b.yMin)*scale);
  }
 }
 const face=f.match.font.face,scale=matrixSize/face.unitsPerEm;
 const a=f.hinted?f.context.ascent/1024:face.ascender*scale,d=f.hinted?f.context.descent/1024:-face.descender*scale,hint=(v:number)=>f.hinted?Math.ceil(v-1e-5):v;
 let pad=hint(Math.min((a+d)/43,mini));w=hint(w);ht=hint(ht);
 const height=5*pad+2*ht,descent=hint(height<=a?2*pad:height<=a+d-2*pad?2*pad+height-a:d*height/(a+d));
 h={font,pad,digitWidth:w,digitHeight:ht,height,descent};hexes.set(f,h);return h;
}
function unknown(map:PangoFontMap,font:PangoFont,cp:number):{ink:TextRectangle;logical:TextRectangle}{
 if(cp===32||cp===0x2423){
  const width=Math.trunc(Math.round(font.pixelSize*1024)/4);
  return {ink:{x:0,y:0,width,height:0},logical:{...font.logical,width}};
 }
 const h=hexbox(map,font),p=h.pad,cols=boxLabel(cp).cols,units=(v:number)=>Math.trunc(v*1024);
 return {ink:{x:units(p),y:units(h.descent-h.height),width:units(4*p+cols*(h.digitWidth+p)),height:units(h.height)},
 logical:{x:0,y:units(h.descent-h.height-p),width:units(5*p+cols*(h.digitWidth+p)),height:units(h.height+2*p)}};
}
function shapeRun(map:PangoFontMap,font:PangoFont,list:Character[],raw=false):PangoGlyph[]{
 const text=list.map(c=>c.text).join(''),start=list[0].start;
 const shape=font.shaper.shape(text,{scale:raw?Math.round(font.pixelSize*1024):font.scale,script:list[0].script,language:list[0].style?.language??font.options.language,rtl:!!(list[0].level&1),letterSpacing:list[0].style?.letterSpacing});
 const glyphs:PangoGlyph[]=[];
 for(const g of shape){
  const cluster=start+g.cluster,cp=list.find(c=>c.start===cluster)?.cp??0;
  const show=list[0].style?.show??0;
  let id=g.id||(UNKNOWN|cp),width=g.id?g.xAdvance:unknown(map,font,cp).logical.width;
  if(ignorable(cp)){
   id=(show&4)&&ignorableNames[cp]?UNKNOWN|cp:EMPTY;
   width=id===EMPTY?0:unknown(map,font,cp).logical.width;
  }else if((show&1)&&/\p{Zs}/u.test(String.fromCodePoint(cp))){
   if(cp===32){
    id=font.match.font.cmap.charIndex(0x2423)||(UNKNOWN|0x2423);
    width=id&UNKNOWN?unknown(map,font,0x2423).logical.width:font.shaper.shape('␣',{scale:font.scale,script:'Latn',language:font.options.language})[0].xAdvance;
   }else{id=UNKNOWN|cp;width=unknown(map,font,cp).logical.width;}
  }else if(cp===0x2028||cp===0x2029){id=UNKNOWN|cp;width=unknown(map,font,cp).logical.width;}
  glyphs.push({id,cluster,width:raw?width:roundUnits(width),xOffset:!raw&&!font.hinted?roundUnits(g.xOffset):g.xOffset,yOffset:!raw&&!font.hinted?roundUnits(-g.yOffset):-g.yOffset||0});
 }
 return glyphs;
}
function itemize(map:PangoFontMap,options:TextFontOptions,desc:PangoFontDescription,list:Character[],raw=false):PangoRun[]{
 const runs:PangoRun[]=[];let group:Character[]=[],font:PangoFont|undefined,last:Character|undefined;
 const flush=()=>{if(!group.length||!font)return;const first=group[0];runs.push({start:first.start,length:group[group.length-1].end-first.start,level:first.level,flags:128,font,style:first.style,rise:first.style?.rise??0,glyphs:shapeRun(map,font,group,raw)});group=[];};
 for(const c of list){
  const styled=c.style?styledDescription(desc,c.style):desc;
  const use=c.emoji?{...styled,families:['emoji']}:styled;
  let f=map.load(options,use,[c.cp]);
  if(c.script==='Hebr'&&desc.families.some(s=>s.toLowerCase()==='monospace'))f=map.load(options,use,[0x05d0]);
  if((c.script==='Hebr'||c.script==='Arab')&&desc.families.some(s=>s.toLowerCase()==='serif'))f=map.load(options,use,[c.script==='Hebr'?0x05d0:0x0627]);
  if(c.cp===32&&group.length&&last!.script===c.script&&last!.level===c.level&&!c.emoji&&!last!.emoji&&c.style===last!.style&&font!.match.font.cmap.charIndex(32))f=font!;
  if(c.cp===9){flush();runs.push({start:c.start,length:c.end-c.start,level:c.level,flags:128,font:f,style:c.style,glyphs:[{id:(c.style?.show??0)&1?UNKNOWN|9:EMPTY,cluster:c.start,width:0,xOffset:0,yOffset:0}]});last=undefined;continue;}
  if(group.length&&(f!==font||c.level!==last!.level||c.script!==last!.script||c.emoji!==last!.emoji||c.style!==last!.style))flush();
  font=f;group.push(c);last=c;
 }
 flush();return visualOrder(runs,runs.map(r=>r.level));
}
function union(a:TextRectangle|null,b:TextRectangle):TextRectangle{
 if(!a)return {...b};const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y);
 return {x,y,width:Math.max(a.x+a.width,b.x+b.width)-x,height:Math.max(a.y+a.height,b.y+b.height)-y};
}
// pango_language_get_sample_string and _pango_cairo_font_get_metrics.
function languageSample(language:string):string{
 const samples:Record<string,string>={en:'The wizard quickly jinxed the gnomes before they vaporized.',he:'\u05d3\u05d2 \u05e1\u05e7\u05e8\u05df \u05e9\u05d8 \u05dc\u05d5 \u05d1\u05d9\u05dd \u05d6\u05da \u05d0\u05da \u05dc\u05e4\u05ea\u05e2 \u05e4\u05d2\u05e9 \u05d7\u05d1\u05d5\u05e8\u05d4 \u05e0\u05d7\u05de\u05d3\u05d4 \u05e9\u05e6\u05e6\u05d4 \u05db\u05da.',ar:'\u0646\u0635 \u062d\u0643\u064a\u0645 \u0644\u0647 \u0633\u0631 \u0642\u0627\u0637\u0639 \u0648\u0630\u0648 \u0634\u0623\u0646 \u0639\u0638\u064a\u0645 \u0645\u0643\u062a\u0648\u0628 \u0639\u0644\u0649 \u062b\u0648\u0628 \u0623\u062e\u0636\u0631 \u0648\u0645\u063a\u0644\u0641 \u0628\u062c\u0644\u062f \u0623\u0632\u0631\u0642.',hi:'\u0928\u0939\u0940\u0902 \u0928\u091c\u0930 \u0915\u093f\u0938\u0940 \u0915\u0940 \u092c\u0941\u0930\u0940 \u0928\u0939\u0940\u0902 \u0915\u093f\u0938\u0940 \u0915\u093e \u092e\u0941\u0901\u0939 \u0915\u093e\u0932\u093e \u091c\u094b \u0915\u0930\u0947 \u0938\u094b \u0909\u092a\u0930 \u0935\u093e\u0932\u093e'};
 return samples[language.toLowerCase().split('-')[0]]??'The quick brown fox jumps over the lazy dog.';

}
function fontDigitWidth(map:PangoFontMap,font:PangoFont,language:string):number{
 const sample=languageSample(language),key=map.metricFontKey(font);
 let byLanguage=map.derivedMetrics.get(key);
 if(!byLanguage){byLanguage=new Map();map.derivedMetrics.set(key,byLanguage);}
 if(byLanguage.has(sample))return byLanguage.get(sample)!;
 // Native inserts the base metrics before recursing into an absolute-size
 // PangoLayout. Its nested context has font-map DPI (96 in the guest).
 byLanguage.set(sample,0);
 if(map.metricRecursion)return 0;
 map.metricRecursion=true;
 try{
  const desc={...font.desc,families:font.match.font.families.slice(0,1),size:Math.round(font.pixelSize*1024)/1024,absolute:true,weight:font.match.font.weight};
  const options={...font.options,dpi:96,language};
  const shape=(text:string)=>{
   const runs=itemize(map,options,desc,chars(text,0,options).list);
   for(const r of runs)fontDigitWidth(map,r.font,language);
   return runs.flatMap(r=>r.glyphs);
  };
  shape(sample);
  const digit=Math.max(0,...shape('0123456789').map(g=>g.width));
  byLanguage.set(sample,digit);return digit;
 }finally{map.metricRecursion=false;}
}
// pango_extents_to_pixels: inclusive rectangle rounding, nearest baseline.
export function pixelMetrics(metrics:TextLayoutMetrics):TextLayoutMetrics{
 const rect=(r:TextRectangle):TextRectangle=>{
  const x=Math.floor(r.x/1024),y=Math.floor(r.y/1024);
  return {x,y,width:Math.ceil((r.x+r.width)/1024)-x,height:Math.ceil((r.y+r.height)/1024)-y};
 };
 return {ink:rect(metrics.ink),logical:rect(metrics.logical),baseline:roundUnits(metrics.baseline)/1024,missingGlyphs:metrics.missingGlyphs};
}
export class PangoLayout {
 lines:PangoLine[]=[];
 private plainText='';
 get text():string{return this.plainText;}
 private ready=false;
 private widthMetrics?:{approximateCharWidth:number;approximateDigitWidth:number};
 private lastMetrics?:TextLayoutMetrics;
 readonly desc:PangoFontDescription;
 // vgtk_text_font_metrics and _context_metrics pass the layout's own
 // description to pango_context_get_metrics, without the context merge.
 private readonly metricsDesc:PangoFontDescription;
 constructor(readonly map:PangoFontMap,readonly options:TextFontOptions){this.desc=layoutDescription(options.description);this.metricsDesc=metricsDescription(options.description);}
 private line(list:Character[],start:number,length:number,y:number,base:number,options:PangoLayoutOptions,wrapEnd=false,insertHyphen=false,ellipsize=false,firstLine=true,applyJustify=false):PangoLine{
  const indent=options.alignment===1?0:Math.round((firstLine?Math.max(0,options.indent??0):Math.max(0,-(options.indent??0)))*1024);
  const fullWidth=Math.round((options.width??-1)*1024),lineWidth=fullWidth>=0?Math.max(0,fullWidth-indent):fullWidth;
  const baseFont=this.map.load(this.options,this.desc);
  let runs=itemize(this.map,this.options,this.desc,list);let x=0,ink:TextRectangle|null=null,logical:TextRectangle|null=null;
  const last=list.at(-1);
  if(wrapEnd&&last){
   const run=runs.find(r=>last.start>=r.start&&last.start<r.start+r.length);
   if(run){
    if(!/\s/u.test(last.text)&&insertHyphen){
     const hyphen=run.font.shaper.shape('\u2010',{scale:run.font.scale,script:last.script,language:this.options.language});
     run.flags|=4;
     run.glyphs.push(...hyphen.map(g=>({id:g.id,cluster:last.start,width:roundUnits(g.xAdvance),xOffset:g.xOffset,yOffset:-g.yOffset||0})));
    }
   }
  }
  const tab=baseFont.shaper.shape('        ',{scale:baseFont.scale,script:'Latn',language:this.options.language}).reduce((a,g)=>a+roundUnits(g.xAdvance),0);
  spaceRuns(runs,list);
  expandTabs(runs,list,tab||51200,indent,options.tabs);
  if(wrapEnd&&last&&/\s/u.test(last.text)&&!(last.cp===0x2028&&((last.style?.show??0)&2))){
   const g=runs.flatMap(r=>r.glyphs).find(g=>g.cluster===last.start);
   if(g){g.id=EMPTY;g.width=0;g.xOffset=0;g.yOffset=0;}
  }
  if(ellipsize){
   runs=ellipsizeRuns(runs,lineWidth,options.ellipsize??0,byte=>{
    const c=list.find(c=>c.start===byte)!;
    const desc=c.style?styledDescription(this.desc,c.style):this.desc;
    const font=this.map.load(this.options,desc);
    const ell=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(c.text)?'\u22ef':'\u2026';
    const value=font.match.font.cmap.charIndex(ell.codePointAt(0)!)?ell:'...';
    const glyphs=font.shaper.shape(value,{scale:font.scale,script:'Latn',language:this.options.language}).map(g=>({id:g.id,cluster:byte,width:roundUnits(g.xAdvance),xOffset:g.xOffset,yOffset:-g.yOffset||0}));
    return {font,glyphs};
   },byte=>{const c=list.find(c=>c.start===byte);return !c||!/^\p{M}$/u.test(c.text);});
  }
  trimSpacing(runs,list,!!base);
  if(applyJustify&&options.justify&&lineWidth>=0&&(wrapEnd||options.justifyLastLine||ellipsize&&runs.some(r=>r.flags&2)))
   justifyRuns(runs,list,lineWidth);
  for(const r of runs){
   let runInk:TextRectangle|null=null,runLogical:TextRectangle|null=null;const startX=x,rise=r.rise??0;
   for(const g of r.glyphs){
    const ext=g.id&UNKNOWN?unknown(this.map,r.font,g.id&~UNKNOWN):{ink:r.font.ink(g.id),logical:r.font.logical};
    if(ext.ink.width&&ext.ink.height)runInk=union(runInk,{...ext.ink,x:x-startX+g.xOffset+ext.ink.x,y:g.yOffset+ext.ink.y});
    runLogical=union(runLogical,{...ext.logical,x:0,width:0});x+=g.width;
   }
   r.glyphInk={...(runInk??zeroRect())};
   const style=r.style,underline=style?.underline??'none',overline=style?.overline==='single';
   if(underline!=='none'||style?.strikethrough||overline){
    const dm=r.font.decorationMetrics(),thickness=dm.underlineThickness,position=dm.underlinePosition;
    const ri=runInk??zeroRect(),left=Math.min(0,ri.x);ri.width=Math.max(x-startX,ri.x+ri.width)-left;ri.x=left;
    if(style?.strikethrough&&!ri.height){ri.y=-dm.strikePosition;ri.height=dm.strikeThickness;}
    if(overline){ri.y-=thickness;ri.height+=thickness;}
    if(underline==='low')ri.height+=2*thickness;
    else if(underline!=='none')ri.height=Math.max(ri.height,(underline.startsWith('single')?1:3)*thickness-position-ri.y);
    runInk=ri;
   }
   if(runInk&&runInk.width&&runInk.height)ink=union(ink,{...runInk,x:startX+runInk.x,y:runInk.y-rise});
   if(runLogical){r.logical={...runLogical,y:runLogical.y-rise};logical=union(logical,r.logical);}
  }
  if(!logical)logical={...baseFont.logical};
  const baseline=y-logical.y;
  let align=options.alignment??0,offset=0;
  const width=Math.round((options.width??-1)*1024);
  if(options.autoDir!==false&&base!==contextDirection(this.options)&&align!==1)align=2-align;
  if(width>0){
   if(align===2)offset=width-x;
   if(align===1){offset=Math.trunc((width-x)/2);if(((width|x)&1023)===0)offset=roundUnits(offset);}
  }
  if(align!==1)offset+=align===2?-indent:indent;
  const rect=ink?{...ink,x:ink.x+offset,y:ink.y+baseline}:{x:offset,y:baseline,width:0,height:0};
  return {start,length,baseline,direction:base,ink:rect,logical:{x:offset,y,width:x,height:logical.height},runs};
 }
 measureUnits(text:string,options:PangoLayoutOptions={}):TextLayoutMetrics{
  this.ready=false;this.lines=[];this.plainText='';
  if(text.includes('\0'))throw Error('Embedded NUL in Pango input');

  let attrs:MarkupSpan[]=[];if(options.markup){const p=parseMarkup(text);text=p.text;attrs=p.attributes;}
  this.plainText=text;
  let y=0,pos=0,ink:TextRectangle|null=null,logical:TextRectangle|null=null,missingGlyphs=0;
  const paragraphs=options.singleParagraph?[text]:text.split(/\r\n|[\n\r\u2029]/u);
  const delimiters=options.singleParagraph?[]:[...text.matchAll(/\r\n|[\n\r\u2029]/gu)].map(m=>encoder.encode(m[0]).length);
  const width=Math.round((options.width??-1)*1024);
  const wrap=options.wrap??2;
  const height=options.height??-1;
  let lineHeight=this.map.load(this.options,this.desc).logical.height;
  let prevBase=chars(text,0,this.options,options.autoDir!==false).base as 0|1;
  for(const [paragraphIndex,paragraph] of paragraphs.entries()){
   if(this.lines.length&&height>=0&&(options.ellipsize?y+lineHeight>height*1024:y>height*1024))break;
   const {list,base}=chars(paragraph,pos,this.options,options.autoDir!==false,prevBase),length=encoder.encode(paragraph).length;
   prevBase=base as 0|1;
   for(const c of list)c.style=attrs.find(a=>a.start<=c.start&&c.start<a.end)?.style;
   const breaks=breakOpportunities(paragraph);
   let at=0,lineOfParagraph=1;
   do{
    const start=list[at]?.start??pos;
    const separator=options.singleParagraph?-1:list.findIndex((c,i)=>i>=at&&c.cp===0x2028);
    let end=separator<0?list.length:separator+1;
    const boundary=(e:number)=>breaks[e]?.word;
    const hyphen=(e:number)=>e<list.length&&breaks[e]?.hyphen;
    const firstLine=lineOfParagraph===1,indent=options.alignment===1?0:Math.round((firstLine?Math.max(0,options.indent??0):Math.max(0,-(options.indent??0)))*1024);
    const available=width>=0?Math.max(0,width-indent):width;
    const make=(e:number)=>this.line(list.slice(at,e),start,(list[e-1]?.end??start)-start,y,base,options,e<list.length,hyphen(e),false,firstLine);
    const ellipsize=!!options.ellipsize&&width>=0&&(height<0?lineOfParagraph>=-height:lineHeight*2>height*1024-y);
    if(ellipsize)end=list.length;
    let line=ellipsize?this.line(list.slice(at),start,(list.at(-1)?.end??start)-start,y,base,options,false,false,true,firstLine):make(end);
    if(!ellipsize&&width>=0&&line.logical.width>available&&at<end){
     const wordEnds:number[]=[],charEnds:number[]=[];
     for(let e=at+1;e<=(separator<0?list.length:separator+1);e++){
      if(boundary(e))wordEnds.push(e);
      if(breaks[e]?.char)charEnds.push(e);
     }
     const fitting=(ends:number[])=>{
      let best:number|undefined;
      for(const e of ends){if(make(e).logical.width<=available)best=e;}
      return best;
     };
     if(wrap===0)end=fitting(wordEnds)??wordEnds[0];
     else if(wrap===1)end=fitting(charEnds)??charEnds[0];
     else end=fitting(wordEnds)??fitting(charEnds)??charEnds[0];
     line=make(end);
    }
    if(options.justify)line=this.line(list.slice(at,end),start,(list[end-1]?.end??start)-start,y,base,options,end<list.length,hyphen(end),ellipsize,firstLine,true);
    for(const r of line.runs)fontDigitWidth(this.map,r.font,this.options.language);
    this.lines.push(line);y+=line.logical.height+Math.round((options.spacing??0)*1024);lineHeight=line.logical.height;lineOfParagraph++;
    ink=union(ink,line.ink);
    logical=union(logical,line.logical);
    for(const r of line.runs)for(const g of r.glyphs)if(g.id&UNKNOWN)missingGlyphs++;
    at=end;
   }while(at<list.length);
   pos+=length+(delimiters[paragraphIndex]??0);
  }
  // Native unconstrained alignment is relative to the widest line.
  if(width<0){
   const max=Math.max(...this.lines.map(l=>l.logical.width));ink=null;logical=null;
   for(const l of this.lines){
    let align=options.alignment??0;if(options.autoDir!==false&&l.direction!==contextDirection(this.options)&&align!==1)align=2-align;
    let delta=align===2?max-l.logical.width:align===1?Math.trunc((max-l.logical.width)/2):0;
    if(align===1&&((max|l.logical.width)&1023)===0)delta=roundUnits(delta);
    l.logical.x+=delta;l.ink.x+=delta;ink=union(ink,l.ink);logical=union(logical,l.logical);
   }
   if(logical){logical.x=0;logical.width=max;}
  }
  const baseline=this.lines[0].baseline;this.lastMetrics={ink:ink??{...zeroRect(),y:baseline},logical:logical!,baseline,missingGlyphs};this.ready=true;return this.lastMetrics;
 }
 measure(text:string,options:PangoLayoutOptions={}):TextLayoutMetrics{return pixelMetrics(this.measureUnits(text,options));}
 fontMetrics(){
  if(this.widthMetrics)return this.widthMetrics;
  const sample=languageSample(this.options.language),list=chars(sample,0,this.options).list;
  const base=this.map.load(this.options,this.metricsDesc);
  const digitWidth=fontDigitWidth(this.map,base,this.options.language);
  const runs=itemize(this.map,this.options,this.metricsDesc,list,true);
  for(const r of runs)fontDigitWidth(this.map,r.font,this.options.language);
  const sum=runs.flatMap(r=>r.glyphs).reduce((a,g)=>a+g.width,0);
  const n=[...sample].reduce((sum,c)=>sum+(/^[\p{Mn}\p{Me}\p{Cf}]$/u.test(c)?0:1),0);
  return this.widthMetrics={approximateCharWidth:Math.trunc(sum/n),approximateDigitWidth:digitWidth};
 }
 contextMetrics(){return this.map.load(this.options,this.metricsDesc).context;}
}
