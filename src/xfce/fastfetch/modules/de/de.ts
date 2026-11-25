// fastfetch 2.71.0 src/modules/de/de.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok } from "../types";
import { ffDetectDEVersion } from '../../detection/de/de_linux';
export const ffPrintDE: Module = async ({guest}) => {
 const version=await ffDetectDEVersion(guest);
 const r={processName:'xfce4-session',prettyName:'Xfce4',version};
 return ok(r,'Desktop Environment',[r.prettyName,r.version].filter(Boolean).join(' '),{ 'process-name':r.processName,'pretty-name':r.prettyName,version:r.version});
};
