// fastfetch 2.71.0 src/modules/kernel/kernel.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { ffSizeAppendNum } from "../../common/impl/size";
import { type Module, ok } from "../types";
export const ffPrintKernel: Module = ({uname,guest,size}) => {
 const r={architecture:uname.machine,name:uname.sysname,release:uname.release,version:uname.version,pageSize:guest.pageSize};
 return ok(r,'Kernel',r.name+' '+r.release,{sysname:r.name,release:r.release,version:r.version,arch:r.architecture,'page-size':ffSizeAppendNum(r.pageSize,size)});
};
