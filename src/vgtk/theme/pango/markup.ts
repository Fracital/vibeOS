// Pango 1.56.4 pango-markup.c: XML text and scoped UTF-8 byte attributes.
// No DOM parsing or external entities. Unsupported attributes fail explicitly.
import {parseColor} from './colors.js';
import {parseFontDescription,type PangoFontDescription} from '../fontDescription.js';
export type MarkupStyle={
 font?:PangoFontDescription;family?:string;weight?:number;style?:PangoFontDescription['style'];
 size?:number;absolute?:boolean;scale?:number;rise?:number;underline?:string;overline?:string;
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
const levels:Record<string,number>={'xx-small':-3,'x-small':-2,small:-1,medium:0,large:1,'x-large':2,'xx-large':3,smaller:-1,larger:1};
function apply(tag:string,attrs:Record<string,string>,parent:MarkupStyle):MarkupStyle{
 const s={...parent};
 const color=(v:string,alpha:boolean)=>parseColor(v,alpha)??fail('invalid color '+v);
 const parseAlpha=(v:string)=>{
  const m=/^([+]?\d+)(%)?$/.exec(v);
  if(!m)return fail('invalid alpha '+v);
  const n=Number(m[1]),max=m[2]?100:65535;
  if(n<1||n>max)return fail('invalid alpha '+v);
  return m[2]?Math.trunc(n*65535/100):n;
 };
 let foregroundAlpha:string|undefined,backgroundAlpha:string|undefined;
 const scale=(n:number)=>{s.scale=(s.scale??1)*n;};
 const size=(v:string)=>{
  if(v in levels){scale(Math.pow(1.2,levels[v]));return;}
  if(/^\d+(?:\.\d+)?%$/.test(v)){scale(parseFloat(v)/100);return;}
  if(/^\d+(?:\.\d+)?pt$/.test(v)){s.size=parseFloat(v);s.absolute=false;s.scale=1;return;}
  s.size=integer(v)/1024;s.absolute=false;s.scale=1;
 };
 if(tag!=='span'&&Object.keys(attrs).length)fail('attributes on '+tag);
 switch(tag){
 case 'markup':case 'span':break;
 case 'b':s.weight=700;break;case 'i':s.style='italic';break;case 'tt':s.family='monospace';break;
 case 'u':s.underline='single';break;case 's':s.strikethrough=true;break;
 case 'big':scale(1.2);break;case 'small':scale(1/1.2);break;
 default:fail('unknown tag '+tag);
 }
 for(const [raw,v] of Object.entries(attrs)){
  const k=raw.replace(/-/g,'_');
  switch(k){
  case 'font':case 'font_desc':s.font=parseFontDescription(v);delete s.family;delete s.weight;delete s.style;delete s.size;delete s.absolute;s.scale=1;break;
  case 'font_family':case 'face':case 'family':s.family=v;break;
  case 'font_weight':case 'weight':s.weight=/^\d+$/.test(v)?integer(v):parseFontDescription('Sans '+v).weight;break;
  case 'font_style':case 'style':if(v!=='normal'&&v!=='italic'&&v!=='oblique')fail('invalid style');s.style=v as PangoFontDescription['style'];break;
  case 'font_size':case 'size':size(v);break;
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
 if(foregroundAlpha!==undefined)s.foregroundAlpha=parseAlpha(foregroundAlpha);
 if(backgroundAlpha!==undefined)s.backgroundAlpha=parseAlpha(backgroundAlpha);
 return s;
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
  if(m[1]){const end=/^\s*>/.exec(input.slice(i));if(!end||stack.length===1||stack.at(-1)!.tag!==tag)return fail('unmatched closing '+tag);stack.pop();i+=end[0].length;continue;}
  const attrs:Record<string,string>=Object.create(null);let self=false;
  for(;;){const end=/^\s*(\/?)>/.exec(input.slice(i));if(end){self=!!end[1];i+=end[0].length;break;}
   const a=/^\s+([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(input.slice(i));if(!a)return fail('bad attribute');
   if(a[1] in attrs)fail('duplicate attribute');attrs[a[1]]=decode(a[2]??a[3]);i+=a[0].length;
  }
  const style=apply(tag,attrs,stack.at(-1)!.style);if(!self)stack.push({tag,style});
 }
 if(stack.length!==1)fail('unclosed '+stack.at(-1)!.tag);
 return {text,attributes};
}
export function styledDescription(base:PangoFontDescription,s:MarkupStyle):PangoFontDescription{
 const d=s.font??base;
 return {...d,families:s.family?s.family.split(',').map(f=>f.trim()):d.families,weight:s.weight??d.weight,style:s.style??d.style,
  size:Math.trunc((s.size??d.size)*(s.scale??1)*1024)/1024,absolute:s.absolute??d.absolute};
}
