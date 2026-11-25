// fastfetch 2.71.0 src/common/impl/percent.c. Numeric and basic bar display.
import type { DisplayOptions } from '../../logo/logo';
export function ffPercentAppendNum(n:number,pipe:boolean,light=false,display?:DisplayOptions):string{
 const color=n<=50?32:n<=80?light?33:93:light?31:91;
 const text=n.toFixed(display?.percent?.ndigits??0).padStart(display?.percent?.width??0)+(display?.percent?.spaceBeforeUnit==='always'?' ':'')+'%';
 return pipe||!((display?.percent?.type??9)&8)?text:'\x1b['+color+'m'+text+'\x1b[m'+(display?.color?.output?'\x1b['+display.color.output+'m':'');
}
export function ffPercentAppendBar(n:number,pipe:boolean,light=false,display?:DisplayOptions):string{
 const width=display?.bar?.width??10,elapsed=Math.round(width*Math.min(100,Math.max(0,n))/100);
 const color=light?37:97,esc=(n:number)=>pipe?'':'\x1b['+n+'m';
 const fill=display?.bar?.charElapsed??'\u25a0',empty=display?.bar?.charTotal??'-';
 let out=esc(color)+'[ ';
 if(elapsed)out+=esc(32)+fill.repeat(elapsed);
 if(elapsed<width)out+=esc(color)+empty.repeat(width-elapsed);
 return out+esc(color)+' ]'+(pipe?'':'\x1b[m'+(display?.color?.output?'\x1b['+display.color.output+'m':''));
}
export function ffPercentRender(used:string,total:string,n:number,pipe:boolean,light=false,display?:DisplayOptions):string{
 const type=display?.percent?.type??9;
 const parts:string[]=[];
 if(type&2)parts.push(ffPercentAppendBar(n,pipe,light,display));
 if(!(type&4))parts.push(used+' / '+total);
 if(type&1){const text=ffPercentAppendNum(n,pipe,light,display);parts.push(parts.length?'('+text+')':text);}
 return parts.join(' ');
}
