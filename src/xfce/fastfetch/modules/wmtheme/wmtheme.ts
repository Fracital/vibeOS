// fastfetch 2.71.0 src/modules/wmtheme/wmtheme.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
import { detectWM } from '../wm/wm';
export const ffPrintWMTheme: Module = async ({guest}) => {
 const wm=await detectWM(guest);if(wm.processName!=='xfwm4')return fail('Unknown WM: '+wm.prettyName);
 const theme=await guest.xfconf('xfwm4','/general/theme');return theme?ok(String(theme),'WM Theme',String(theme),{result:String(theme)}):fail("Couldn't find xfwm4::/general/theme in XFConf");
};
