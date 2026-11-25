// fastfetch 2.71.0 src/modules/shell/shell.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok } from "../types";
import { ffDetectShell } from '../../detection/terminalshell/terminalshell_linux';
export const ffPrintShell: Module = async ({guest}) => {const r=await ffDetectShell(guest);return ok(r,'Shell',[r.prettyName,r.version].filter(Boolean).join(' '),r);};
