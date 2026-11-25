// fastfetch 2.71.0 src/modules/kernel/kernel.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok } from "../types";
export const ffPrintKernel: Module = ({uname,guest}) => {
 const r={architecture:uname.machine,name:uname.sysname,release:uname.release,version:uname.version,pageSize:guest.pageSize};
 return ok(r,'Kernel',r.name+' '+r.release,r);
};
