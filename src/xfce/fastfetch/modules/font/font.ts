// fastfetch 2.71.0 src/modules/font/font.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
import { ffDetectGTK, ffAppendGTK } from '../../detection/gtk_qt/gtk';
export function prettyFont(value:string) {const m=/^(.*?)\s+(\d+(?:\.\d+)?)$/.exec(value);return m?m[1]+' ('+m[2]+'pt)':value;}
export const ffPrintFont: Module = async ({guest}) => {
 const fonts=(await ffDetectGTK(guest,'/Gtk/FontName','gtk-font-name')).map(prettyFont),display=ffAppendGTK(fonts);
 return display?ok({display,fonts:['',...fonts]},'Font',display):fail('Failed to detect font');
};
