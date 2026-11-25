// fastfetch 2.71.0 src/modules/terminalfont/terminalfont.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
import { ffDetectTerminal } from '../../detection/terminalshell/terminalshell_linux';
import { property } from '../../guest';
import { prettyFont } from '../font/font';
export const ffPrintTerminalFont: Module = async ({guest}) => {
 const term=await ffDetectTerminal(guest);
 if(term.exeName!=='xfce4-terminal')return fail('Unknown terminal: '+term.prettyName);
 const path=(guest.env.XDG_CONFIG_HOME||guest.identity.homeDir.replace(/\/$/,'')+'/.config')+'/xfce4/terminal/terminalrc';
 const font=property(await guest.readText(path)??'','FontName','=');
 return font?ok({font},'Terminal Font',prettyFont(font)):fail("Couldn't find terminal font");
};
