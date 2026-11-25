// fastfetch 2.71.0 src/modules/swap/swap.c.
import { type Module, fail } from "../types";
import { ffDetectSwap } from '../../detection/swap/swap_linux';
import { ffSizeAppendNum } from '../../common/impl/size';
import { ffPercentAppendNum,ffPercentAppendBar,ffPercentRender,modulePercent } from '../../common/impl/percent';
import { failed } from '../../guest';
export const ffPrintSwap: Module = async ({guest,size,pipe,display},options) => {
 const r=await ffDetectSwap(guest); if(failed(r))return fail(r.error);
 const result=r.map(x=>({name:x.name,total:x.bytesTotal,used:x.bytesUsed}));
 const items=options.separate&&r.length?result:[{name:'',used:result.reduce((s,x)=>s+x.used,0),total:result.reduce((s,x)=>s+x.total,0)}];
 display=modulePercent(display,options.percent);const type=display.percent?.type??9;
 return {result,lines:items.map((x,i)=>{
  const used=ffSizeAppendNum(x.used,size),total=ffSizeAppendNum(x.total,size),n=x.total?100*x.used/x.total:0;
  const percentage=type&1?ffPercentAppendNum(n,pipe,guest.terminalLightTheme,display):'',bar=type&2?ffPercentAppendBar(n,pipe,guest.terminalLightTheme,display):'';
  let text=ffPercentRender(used,total,n,pipe,guest.terminalLightTheme,display);
  if(!x.total)text=[bar,(type&4)?ffPercentAppendNum(0,pipe,guest.terminalLightTheme,display):r.length?'Unused':'Disabled'].filter(Boolean).join(' ');
  return {key:x.name?'Swap ('+x.name+')':'Swap',text,args:{used,total,percentage,'percentage-bar':bar,name:x.name},keyArgs:{index:options.separate?i+1:0,name:x.name,icon:'','module-name':'Swap'}};
 })};
};
