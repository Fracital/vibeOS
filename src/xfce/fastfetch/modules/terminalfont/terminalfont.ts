// fastfetch 2.71.0 src/modules/terminalfont/terminalfont.c.
// Default output and JSON, format arguments included.
import { type Module, fail, ok } from '../types';
import { failed } from '../../guest';
import { ffDetectTerminalFont } from '../../detection/terminalfont/terminalfont_linux';
export const ffPrintTerminalFont: Module=async({guest})=>{
	const r=await ffDetectTerminalFont(guest);
	if(failed(r))return fail(r.error);
	const {font,fallback}=r;
	return ok(r,'Terminal Font',font.pretty+(fallback.pretty?' / '+fallback.pretty:''),{combined:font.pretty,name:font.name,size:font.size,styles:font.styles});
};
