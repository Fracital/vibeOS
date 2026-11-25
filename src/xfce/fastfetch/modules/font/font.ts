// fastfetch 2.71.0 src/modules/font/font.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
import { ffDetectGTK, ffAppendGTK } from '../../detection/gtk_qt/gtk';
import { ffFontInitPango } from "../../common/impl/font";
export function prettyFont(value:string) {return ffFontInitPango(value).pretty;}
export const ffPrintFont: Module = async ({guest}) => {
 const fonts=(await ffDetectGTK(guest,'/Gtk/FontName','gtk-font-name')).map(prettyFont),display=ffAppendGTK(fonts);
 return display?ok({display,fonts:['',...fonts]},'Font',display,{font1:'',font2:fonts[0],font3:fonts[1],font4:fonts[2],combined:display}):fail('Failed to detect font');
};
