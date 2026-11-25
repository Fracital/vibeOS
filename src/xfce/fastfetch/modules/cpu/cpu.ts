// fastfetch 2.71.0 src/modules/cpu/cpu.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
import { ffDetectCPUImpl } from '../../detection/cpu/cpu_linux';
import { failed } from '../../guest';
export const ffPrintCPU: Module = async ({guest}) => {
 const r=await ffDetectCPUImpl(guest); if(failed(r))return fail(r.error);
 return ok(r,'CPU',r.cpu+' ('+r.cores.online+')',{name:r.cpu,cores:r.cores.online});
};
