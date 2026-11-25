// fastfetch 2.71.0 src/modules/memory/memory.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
import { ffDetectMemory } from '../../detection/memory/memory_linux';
import { ffSizeAppendNum } from '../../common/impl/size';
import { ffPercentAppendNum, ffPercentRender } from '../../common/impl/percent';
import { failed } from '../../guest';
export const ffPrintMemory: Module = async ({guest,size,pipe,display}) => {
 const r=await ffDetectMemory(guest); if(failed(r))return fail(r.error);
 const used=ffSizeAppendNum(r.bytesUsed,size),total=ffSizeAppendNum(r.bytesTotal,size),percentage=ffPercentAppendNum(r.bytesTotal?r.bytesUsed/r.bytesTotal*100:0,pipe,guest.terminalLightTheme,display);
 return ok({total:r.bytesTotal,used:r.bytesUsed},'Memory',ffPercentRender(used,total,r.bytesTotal?r.bytesUsed/r.bytesTotal*100:0,pipe,guest.terminalLightTheme,display),{used,total,percentage});
};
