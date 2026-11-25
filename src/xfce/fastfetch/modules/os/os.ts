// fastfetch 2.71.0 src/modules/os/os.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok } from "../types";
import { ffDetectOSImpl } from '../../detection/os/os_linux';
export const ffPrintOS: Module = async ({guest,uname}) => {
 const r=await ffDetectOSImpl(guest);
 const name=r.prettyName || [r.name,r.version || r.versionID].filter(Boolean).join(' ');
 return ok(r,'OS',[name,uname.machine].filter(Boolean).join(' '),{...r,arch:uname.machine});
};
