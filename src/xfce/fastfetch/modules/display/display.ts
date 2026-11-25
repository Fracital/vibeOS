// fastfetch 2.71.0 src/modules/display/display.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, fail } from "../types";
import { ffConnectDisplayServerImpl } from '../../detection/displayserver/linux/drm';
export const ffPrintDisplay: Module = async ({guest},options) => {
 const r=await ffConnectDisplayServerImpl(guest);
 if(!r.length)return fail('Failed to detect display');
 const lines=r.map(x=>({key:options.compactType==='original'?'Display':'Display ('+x.name+')',text:x.output.width+'x'+x.output.height}));
 return {result:r,lines};
};
