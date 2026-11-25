// fastfetch 2.71.0 src/modules/icons/icons.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
import { ffDetectGTK, ffAppendGTK } from '../../detection/gtk_qt/gtk';
export const ffPrintIcons: Module = async ({guest}) => {
 const icons2=ffAppendGTK(await ffDetectGTK(guest,'/Net/IconThemeName','gtk-icon-theme-name'));
 return icons2?ok({icons1:'',icons2},'Icons',icons2,{icons1:'',icons2}):fail('Failed to detect icons');
};
