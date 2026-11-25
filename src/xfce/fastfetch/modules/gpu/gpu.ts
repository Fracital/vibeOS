// fastfetch 2.71.0 src/modules/gpu/gpu.c. Patched WebGL-only detection.
import { type Module, fail } from "../types";
import { ffDetectGPUImpl } from '../../detection/gpu/gpu_linux';
export const ffPrintGPU: Module = async ({guest}) => {
 const r=await ffDetectGPUImpl(guest);if(!r.length)return fail('GPU detection failed');
 return {result:r,lines:r.map((x,i)=>({key:r.length===1?'GPU':'GPU '+(i+1),text:x.name,args:{vendor:x.vendor,name:x.name,driver:x.driver,temperature:'','core-count':-1,type:'Unknown','dedicated-total':'','dedicated-used':'','shared-total':'','shared-used':'','platform-api':x.platformApi,frequency:'',index:i,'dedicated-percentage-num':'','dedicated-percentage-bar':'','shared-percentage-num':'','shared-percentage-bar':'','core-usage-num':'','core-usage-bar':'','memory-type':'','pcie-max-speed':'','pcie-curr-speed':''}}))};
};
