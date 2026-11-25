// fastfetch 2.71.0 src/modules/wm/wm.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
export async function detectWM(guest: import('../../guest').Guest) {
 for(const pid of await guest.readDir('/proc')??[]) {
  if(!/^\d+$/.test(pid))continue;
  const comm=(await guest.readText('/proc/'+pid+'/comm'))?.trim();
  if(comm==='xfwm4')return {processName:comm,prettyName:'Xfwm4',protocolName:'',pluginName:'',version:''};
 }
 const name=guest.env.XDG_CURRENT_DESKTOP || guest.env.DESKTOP_SESSION || '';
 return {processName:name,prettyName:name,protocolName:'',pluginName:'',version:''};
}
export const ffPrintWM: Module = async ({guest}) => {const r=await detectWM(guest);return r.prettyName?ok(r,'Window Manager',r.prettyName,{ 'process-name':r.processName,'pretty-name':r.prettyName,'protocol-name':r.protocolName,'plugin-name':r.pluginName,version:r.version}):fail('Failed to detect WM');};
