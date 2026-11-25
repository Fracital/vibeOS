// fastfetch 2.71.0 src/modules/host/host.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
import { ffDetectHost } from '../../detection/host/host_linux';
import { failed } from '../../guest';
export const ffPrintHost: Module = async ({guest}) => {
 const r=await ffDetectHost(guest); if(failed(r))return fail(r.error);
 return ok(r,'Host',[r.family,r.name].filter(Boolean).join(' ')+(r.version?' ('+r.version+')':''),{...r});
};
