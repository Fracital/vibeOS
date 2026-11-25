// fastfetch 2.71.0 src/modules/swap/swap.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
import { ffDetectSwap } from '../../detection/swap/swap_linux';
import { ffSizeAppendNum } from '../../common/impl/size';
import { ffPercentAppendNum } from '../../common/impl/percent';
import { failed } from '../../guest';
export const ffPrintSwap: Module = async ({guest,size,pipe,percent}) => {
 const r=await ffDetectSwap(guest); if(failed(r))return fail(r.error);
 const result=r.map(x=>({name:x.name,total:x.bytesTotal,used:x.bytesUsed}));
 const used=r.reduce((s,x)=>s+x.bytesUsed,0),total=r.reduce((s,x)=>s+x.bytesTotal,0);
 return ok(result,'Swap',total?ffSizeAppendNum(used,size)+' / '+ffSizeAppendNum(total,size)+(percent?' ('+ffPercentAppendNum(100*used/total,pipe,guest.terminalLightTheme)+')':''):'Disabled');
};
