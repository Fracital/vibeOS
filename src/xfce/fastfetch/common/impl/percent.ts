// fastfetch 2.71.0 src/common/impl/percent.c. Numeric and basic bar display.
import { ffParseColor } from './format';
import type { DisplayOptions } from '../../logo/logo';
export function ffPercentAppendNum(n:number,pipe:boolean,light=false,display?:DisplayOptions):string{
 const p=display?.percent;const green=p?.green??50,yellow=p?.yellow??80;
 const color=n<=green?ffParseColor(p?.colorGreen??'32'):n<=yellow?ffParseColor(p?.colorYellow??(light?'33':'93')):ffParseColor(p?.colorRed??(light?'31':'91'));
 const text=n.toFixed(display?.percent?.ndigits??0).padStart(display?.percent?.width??0)+(display?.percent?.spaceBeforeUnit==='always'?' ':'')+'%';
 return pipe||!((display?.percent?.type??9)&8)?text:'\x1b['+color+'m'+text+'\x1b[m'+(display?.color?.output?'\x1b['+display.color.output+'m':'');
}
export function ffPercentAppendBar(n:number,pipe:boolean,light=false,display?:DisplayOptions):string{
 const width=display?.bar?.width??10,elapsed=Math.round(width*Math.min(100,Math.max(0,n))/100);
 const color=light?'37':'97',esc=(n:string)=>pipe||!n?'':'\x1b['+n+'m';
 const fill=display?.bar?.charElapsed??'\u25a0',empty=display?.bar?.charTotal??'-';
 const p=display?.percent,bar=display?.bar;
 const green=p?.green??50,yellow=p?.yellow??80;
 const colorAt=(pct:number)=>ffParseColor(pct<=green?p?.colorGreen??'32':pct<=yellow?p?.colorYellow??(light?'33':'93'):p?.colorRed??(light?'31':'91'));
 const border=ffParseColor(bar?.colorBorder??color),total=ffParseColor(bar?.colorTotal??color);
 let out=esc(border)+(bar?.borderLeft??'[ ');
 let previous='';
 for(let i=0;i<elapsed;i++){const c=bar?.colorElapsed&&bar.colorElapsed!=='auto'?ffParseColor(bar.colorElapsed):colorAt((p?.type??9)&16?n:(i+1)*100/width);if(c!==previous){out+=esc(c);previous=c;}out+=fill;}
 if(elapsed<width)out+=esc(total)+empty.repeat(width-elapsed);
 return out+esc(border)+(bar?.borderRight??' ]')+(pipe?'':'\x1b[m'+(display?.color?.output?'\x1b['+display.color.output+'m':''));
}
export function ffPercentRender(used:string,total:string,n:number,pipe:boolean,light=false,display?:DisplayOptions):string{
 const type=display?.percent?.type??9;
 const parts:string[]=[];
 if(type&2)parts.push(ffPercentAppendBar(n,pipe,light,display));
 if(!(type&4))parts.push(used+' / '+total);
 if(type&1){const text=ffPercentAppendNum(n,pipe,light,display);parts.push(parts.length?'('+text+')':text);}
 return parts.join(' ');
}

export function modulePercent(display:DisplayOptions|undefined,option:unknown):DisplayOptions {
 const p=option&&typeof option==='object'?option as NonNullable<DisplayOptions['percent']>:undefined;
 return {...display,percent:{...display?.percent,...p,type:p?.type||(display?.percent?.type??9)}};
}
