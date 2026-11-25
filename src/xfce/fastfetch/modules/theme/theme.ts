// fastfetch 2.71.0 src/modules/theme/theme.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
import { ffDetectGTK, ffAppendGTK } from '../../detection/gtk_qt/gtk';
export const ffPrintTheme: Module = async ({guest}) => {
 const theme2=ffAppendGTK(await ffDetectGTK(guest,'/Net/ThemeName','gtk-theme-name'));
 return theme2?ok({theme1:'',theme2},'Theme',theme2,{theme1:'',theme2}):fail('Failed to detect theme');
};
