// fastfetch 2.71.0 src/modules/memory/memory.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
import { ffDetectMemory } from '../../detection/memory/memory_linux';
import { ffSizeAppendNum } from '../../common/impl/size';
import { ffPercentAppendNum, ffPercentRender,ffPercentAppendBar,modulePercent } from '../../common/impl/percent';
import { failed } from '../../guest';
export const ffPrintMemory: Module = async ({guest,size,pipe,display},options) => {
 const r=await ffDetectMemory(guest); if(failed(r))return fail(r.error);
 display=modulePercent(display,options.percent);
 const type=display.percent?.type??9,n=r.bytesTotal?r.bytesUsed/r.bytesTotal*100:0;
 const used=ffSizeAppendNum(r.bytesUsed,size),total=ffSizeAppendNum(r.bytesTotal,size),percentage=type&1?ffPercentAppendNum(n,pipe,guest.terminalLightTheme,display):'',bar=type&2?ffPercentAppendBar(n,pipe,guest.terminalLightTheme,display):'';
 return ok({total:r.bytesTotal,used:r.bytesUsed},'Memory',r.bytesTotal?ffPercentRender(used,total,n,pipe,guest.terminalLightTheme,display):'Disabled',{used,total,percentage,'percentage-bar':bar});
};
