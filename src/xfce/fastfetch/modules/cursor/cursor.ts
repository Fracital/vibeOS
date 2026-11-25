// fastfetch 2.71.0 src/modules/cursor/cursor.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
export const ffPrintCursor: Module = async ({guest}) => {
 const theme=String(await guest.xfconf('xsettings','/Gtk/CursorThemeName')??guest.env.XCURSOR_THEME??'');
 const size=String(await guest.xfconf('xsettings','/Gtk/CursorThemeSize')??guest.env.XCURSOR_SIZE??'');
 if(!theme)return fail("Couldn't find cursor");
 return ok({theme,size},'Cursor',(theme.replace(/cursors?$/i,'').replace(/[-_]+$/,'')||'default')+(size?' ('+size+'px)':''));
};
