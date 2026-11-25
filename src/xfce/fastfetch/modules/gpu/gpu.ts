// fastfetch 2.71.0 src/modules/gpu/gpu.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, fail } from "../types";
import { ffDetectGPUImpl } from '../../detection/gpu/gpu_linux';
export const ffPrintGPU: Module = async ({guest}) => {
 const r=await ffDetectGPUImpl(guest);if(!r.length)return fail('GPU detection failed');
 return {result:r,lines:r.map((x,i)=>({key:r.length===1?'GPU':'GPU '+(i+1),text:x.name})),args:{name:r[0].name}};
};
