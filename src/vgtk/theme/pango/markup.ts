// Pango 1.56.4 pango-markup.c: XML text and scoped UTF-8 byte attributes.
// No DOM parsing or external entities. Unsupported attributes fail explicitly.
import {parseColor} from './colors.js';
import type {PangoFontDescription} from '../fontDescription.js';
import {fontDescriptionFromString,resolvedDescription,MASK,asciiStrtod,type PangoDescriptionFields} from './fontDescription.js';
// pango-markup.c font attributes of one open tag, in the order they enter
// the attribute iterator's stack: the size or scale attribute made when a
// tag that changed the relative size level closes, then the tag's own
// attributes in the order span_parse_func adds them.
export type FontAttr={kind:'desc';desc:PangoDescriptionFields}|{kind:'family';value:string}|{kind:'style';value:number}|
 {kind:'weight';value:number}|{kind:'size';units:number}|{kind:'scale';value:number};
interface TagFont{own:FontAttr[];close?:FontAttr;scaleLevel:number;delta:number;baseScale:number;baseSize:number;hasBase:boolean}
export type MarkupStyle={
 tags?:TagFont[];rise?:number;underline?:string;overline?:string;
 strikethrough?:boolean;foreground?:string;background?:string;foregroundAlpha?:number;backgroundAlpha?:number;
 underlineColor?:string;overlineColor?:string;strikethroughColor?:string;language?:string;letterSpacing?:number;show?:number;
};
export interface MarkupSpan {start:number;end:number;style:MarkupStyle}
export interface ParsedMarkup {text:string;attributes:MarkupSpan[]}
const encoder=new TextEncoder();
const fail=(s:string):never=>{throw Error('Invalid Pango markup: '+s);};
function decode(s:string):string{
 return s.replace(/&(?:[^;&]*;|[^;&]*)/g,entity=>{
  const names:Record<string,string>={'&amp;':'&','&lt;':'<','&gt;':'>','&apos;':"'",'&quot;':'"'};
  if(entity in names)return names[entity];
  const m=/^&#(x[0-9a-fA-F]+|[0-9]+);$/.exec(entity);
  if(!m)return fail('invalid entity');
  const cp=m[1][0]==='x'?parseInt(m[1].slice(1),16):Number(m[1]);
  if(!Number.isInteger(cp)||cp<=0||cp>0x10ffff||cp>=0xd800&&cp<=0xdfff)return fail('invalid character reference');
  return String.fromCodePoint(cp);
 });
}
function integer(s:string):number{if(!/^[+-]?\d+$/.test(s)||!Number.isSafeInteger(Number(s)))return fail('invalid integer '+s);return Number(s);}
function boolean(s:string):boolean{if(s==='true')return true;if(s==='false')return false;return fail('invalid boolean '+s);}
const scaleFactor=(level:number,base:number)=>{let f=base;for(let i=0;i<level;i++)f*=1.2;for(let i=level;i<0;i++)f/=1.2;return f;};
const styleValue=(v:string):number|undefined=>({normal:0,oblique:1,italic:2} as Record<string,number>)[v];
function apply(tag:string,attrs:Record<string,string>,parent:MarkupStyle):MarkupStyle{
 const s={...parent};
 const up=parent.tags?.at(-1);
 const font:TagFont={own:[],scaleLevel:up?.scaleLevel??0,delta:0,baseScale:up?.baseScale??1,baseSize:up?.baseSize??0,hasBase:up?.hasBase??false};
 s.tags=[...(parent.tags??[]),font];
 const add=(a:FontAttr)=>{font.own.push(a);};
 const level=(d:number)=>{font.delta+=d;font.scaleLevel+=d;};
 const absoluteSize=(units:number)=>{font.baseSize=units;font.hasBase=true;font.scaleLevel=0;font.delta=0;};
 const absoluteScale=(f:number)=>{font.baseScale=f;font.hasBase=false;font.scaleLevel=0;font.delta=0;};
 const color=(v:string,alpha:boolean)=>parseColor(v,alpha)??fail('invalid color '+v);
 const parseAlpha=(v:string)=>{
  const m=/^([+]?\d+)(%)?$/.exec(v);
  if(!m)return fail('invalid alpha '+v);
  const n=Number(m[1]),max=m[2]?100:65535;
  if(n<1||n>max)return fail('invalid alpha '+v);
  return m[2]?Math.trunc(n*65535/100):n;
 };
 let foregroundAlpha:string|undefined,backgroundAlpha:string|undefined;
 // parse_length: an integer in Pango units, or a float followed by "pt".
 const length=(v:string):number|undefined=>{
  if(/^[+-]?\d+$/.test(v))return Number(v);
  const [val,used]=asciiStrtod(v);
  if(used&&v.slice(used)==='pt'&&Number.isFinite(val))return Math.trunc(val*1024);
 };
 const levels:Record<string,number>={'xx-small':-3,'x-small':-2,small:-1,medium:0,large:1,'x-large':2,'xx-large':3};
 const size=(v:string)=>{
  const n=length(v);
  if(n!==undefined&&n>0){add({kind:'size',units:n});absoluteSize(n);return;}
  if(v==='smaller'){level(-1);return;}
  if(v==='larger'){level(1);return;}
  let factor:number;
  if(v in levels)factor=scaleFactor(levels[v],1);
  else{const [val,used]=asciiStrtod(v);if(!(used&&v.slice(used)==='%'&&val>0))return fail('invalid size '+v);factor=val/100;}
  add({kind:'scale',value:factor});absoluteScale(factor);
 };
 if(tag!=='span'&&Object.keys(attrs).length)fail('attributes on '+tag);
 switch(tag){
 case 'markup':case 'span':break;
 case 'b':add({kind:'weight',value:700});break;case 'i':add({kind:'style',value:2});break;case 'tt':add({kind:'family',value:'Monospace'});break;
 case 'u':s.underline='single';break;case 's':s.strikethrough=true;break;
 case 'big':level(1);break;case 'small':level(-1);break;
 default:fail('unknown tag '+tag);
 }
 const font_={desc:undefined as string|undefined,family:undefined as string|undefined,size:undefined as string|undefined,style:undefined as string|undefined,weight:undefined as string|undefined};
 for(const [raw,v] of Object.entries(attrs)){
  const k=raw.replace(/-/g,'_');
  switch(k){
  case 'font':case 'font_desc':font_.desc=v;break;
  case 'font_family':case 'face':case 'family':font_.family=v;break;
  case 'font_weight':case 'weight':font_.weight=v;break;
  case 'font_style':case 'style':font_.style=v;break;
  case 'font_size':case 'size':font_.size=v;break;
  case 'show':{
   const flags:Record<string,number>={none:0,spaces:1,'line-breaks':2,ignorables:4};
   let show=0;for(const flag of v.split('|').map(s=>s.trim())){if(!Object.hasOwn(flags,flag))fail('invalid show flag');show|=flags[flag];}
   s.show=show;break;
  }
  case 'letter_spacing':s.letterSpacing=integer(v);break;
  case 'rise':s.rise=integer(v);break;
  case 'underline':if(!['none','single','double','low','error','single-line','double-line','error-line'].includes(v))fail('invalid underline');s.underline=v;break;
  case 'overline':if(v!=='none'&&v!=='single')fail('invalid overline');s.overline=v;break;
  case 'overline_color':s.overlineColor=color(v,false).rgb;break;
  case 'strikethrough':s.strikethrough=boolean(v);break;
  case 'foreground':case 'fgcolor':case 'color':{const c=color(v,true);s.foreground=c.rgb;if(c.alpha!==65535)s.foregroundAlpha=c.alpha;break;}
  case 'background':case 'bgcolor':{const c=color(v,true);s.background=c.rgb;if(c.alpha!==65535)s.backgroundAlpha=c.alpha;break;}
  case 'alpha':case 'fgalpha':foregroundAlpha=v;break;
  case 'background_alpha':case 'bgalpha':backgroundAlpha=v;break;
  case 'underline_color':s.underlineColor=color(v,false).rgb;break;case 'strikethrough_color':s.strikethroughColor=color(v,false).rgb;break;
  case 'lang':s.language=v;break;
  default:fail('unsupported attribute '+raw);
  }
 }
 // span_parse_func: the description first, then family, size, style, weight.
 if(font_.desc!==undefined){const desc=fontDescriptionFromString(font_.desc);add({kind:'desc',desc});absoluteSize(desc.size);}
 if(font_.family!==undefined)add({kind:'family',value:font_.family});
 if(font_.size!==undefined)size(font_.size);
 if(font_.style!==undefined){const v=styleValue(font_.style);if(v===undefined)fail('invalid style');add({kind:'style',value:v!});}
 if(font_.weight!==undefined){
  const v=/^\d+$/.test(font_.weight)?integer(font_.weight):(fontDescriptionFromString('Sans '+font_.weight).mask&MASK.WEIGHT?resolvedDescription(fontDescriptionFromString('Sans '+font_.weight)).weight:fail('invalid weight'));
  add({kind:'weight',value:v});
 }
 if(foregroundAlpha!==undefined)s.foregroundAlpha=parseAlpha(foregroundAlpha);
 if(backgroundAlpha!==undefined)s.backgroundAlpha=parseAlpha(backgroundAlpha);
 return s;
}
// markup_data_close_tag: a tag that changed the relative size level adds a
// size attribute from the absolute base size, or a scale attribute.
function closeTag(style:MarkupStyle):void{
 const t=style.tags?.at(-1);if(!t||!t.delta)return;
 t.close=t.hasBase?{kind:'size',units:Math.trunc(scaleFactor(t.scaleLevel,1)*t.baseSize)}:{kind:'scale',value:scaleFactor(t.scaleLevel,t.baseScale)};
}
export function parseMarkup(input:string):ParsedMarkup{
 const stack:{tag:string;style:MarkupStyle}[]=[{tag:'',style:{}}],attributes:MarkupSpan[]=[];
 let text='',pos=0,i=0;
 const append=(chunk:string)=>{const value=decode(chunk),end=pos+encoder.encode(value).length;if(end>pos){const style=stack.at(-1)!.style;const last=attributes.at(-1);if(last&&last.style===style)last.end=end;else attributes.push({start:pos,end,style});text+=value;pos=end;}};
 while(i<input.length){
  if(input[i]!=='<'){let end=input.indexOf('<',i);if(end<0)end=input.length;append(input.slice(i,end));i=end;continue;}
  if(input.startsWith('<!--',i)){const end=input.indexOf('-->',i+4);if(end<0)fail('unclosed comment');i=end+3;continue;}
  const m=/^<(\/?)([A-Za-z][\w-]*)/.exec(input.slice(i));if(!m)return fail('bad tag');
  const tag=m[2];i+=m[0].length;
  if(m[1]){const end=/^\s*>/.exec(input.slice(i));if(!end||stack.length===1||stack.at(-1)!.tag!==tag)return fail('unmatched closing '+tag);closeTag(stack.pop()!.style);i+=end[0].length;continue;}
  const attrs:Record<string,string>=Object.create(null);let self=false;
  for(;;){const end=/^\s*(\/?)>/.exec(input.slice(i));if(end){self=!!end[1];i+=end[0].length;break;}
   const a=/^\s+([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(input.slice(i));if(!a)return fail('bad attribute');
   if(a[1] in attrs)fail('duplicate attribute');attrs[a[1]]=decode(a[2]??a[3]);i+=a[0].length;
  }
  const style=apply(tag,attrs,stack.at(-1)!.style);if(!self)stack.push({tag,style});else closeTag(style);
 }
 if(stack.length!==1)fail('unclosed '+stack.at(-1)!.tag);
 return {text,attributes};
}
// pango_attr_iterator_get_font: innermost attribute of each kind wins, a
// font description sets only its own fields, the innermost scale applies
// to the final size (truncated to Pango units like the gint setter).
export function styledDescription(base:PangoFontDescription,s:MarkupStyle):PangoFontDescription{
 if(!s.tags?.length)return base;
 const stack=s.tags.flatMap(t=>t.close?[t.close,...t.own]:t.own);
 const d={...base,families:base.families.slice()};
 let units=Math.round(base.size*1024),mask=0,scale:number|undefined;
 for(let i=stack.length-1;i>=0;i--){
  const a=stack[i];
  if(a.kind==='desc'){
   const r=resolvedDescription(a.desc),take=a.desc.mask&~mask;mask|=take;
   if(take&MASK.FAMILY)d.families=r.families;
   if(take&MASK.STYLE)d.style=r.style;
   if(take&MASK.WEIGHT)d.weight=r.weight;
   if(take&MASK.STRETCH)d.stretch=r.stretch;
   if(take&MASK.SIZE){units=a.desc.size;d.absolute=a.desc.absolute;}
  }else if(a.kind==='family'){if(!(mask&MASK.FAMILY)){mask|=MASK.FAMILY;d.families=a.value.split(',').map(f=>f.trim());}}
  else if(a.kind==='style'){if(!(mask&MASK.STYLE)){mask|=MASK.STYLE;d.style=a.value===2?'italic':a.value===1?'oblique':'normal';}}
  else if(a.kind==='weight'){if(!(mask&MASK.WEIGHT)){mask|=MASK.WEIGHT;d.weight=a.value;}}
  else if(a.kind==='size'){if(!(mask&MASK.SIZE)){mask|=MASK.SIZE;units=a.units;d.absolute=false;}}
  else if(scale===undefined)scale=a.value;
 }
 if(scale!==undefined)units=Math.trunc(scale*units);
 d.size=units/1024;
 return d;
}
