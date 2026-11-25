// fastfetch 2.71.0 src/modules/terminal/terminal.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
import { ffDetectTerminal } from '../../detection/terminalshell/terminalshell_linux';
export const ffPrintTerminal: Module = async ({guest}) => {const r=await ffDetectTerminal(guest);return r.prettyName?ok(r,'Terminal',[r.prettyName,r.version].filter(Boolean).join(' '),{ 'process-name':r.processName,exe:r.exe,'exe-name':r.exeName,pid:r.pid,'pretty-name':r.prettyName,version:r.version,'exe-path':r.exePath,tty:r.tty}):fail('Failed to detect terminal');};
