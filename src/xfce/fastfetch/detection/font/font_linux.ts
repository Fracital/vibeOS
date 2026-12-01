// fastfetch 2.71.0 src/detection/font/font.h, font.c and font_linux.c.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendS, ffStrbufIgnCaseEqualS } from '../../common/FFstrbuf';
import { ffParseGTK } from '../../common/impl/parsing';
import { ffFontInit, ffFontInitPango, ffFontInitQt } from '../../common/impl/font';
import { ffDetectGTK2, ffDetectGTK3, ffDetectGTK4, ffDetectQt } from '../gtk_qt/gtk_qt';
import { ffConnectDisplayServer, FF_WM_PROTOCOL_TTY } from '../displayserver/displayserver';

export const FF_DETECT_FONT_NUM_FONTS = 4;
// Linux: fonts are Qt, GTK2, GTK3, GTK4
export interface FFFontResult { fonts: FFstrbuf[]; display: FFstrbuf }

function generateString(font: FFFontResult): void {
	if (font.fonts[0].length > 0) {
		ffStrbufAppend(font.display, font.fonts[0]);
		ffStrbufAppendS(font.display, ' [Qt]');
		for (let i = 1; i < font.fonts.length; i++) {
			if (font.fonts[i].length > 0) { ffStrbufAppendS(font.display, ', '); break; }
		}
	}
	ffParseGTK(font.display, font.fonts[1], font.fonts[2], font.fonts[3]);
}

async function ffDetectFontImpl(ff: FF, result: FFFontResult): Promise<string | null> {
	const wmde = await ffConnectDisplayServer(ff);
	if (ffStrbufIgnCaseEqualS(wmde.wmProtocolName, FF_WM_PROTOCOL_TTY)) return "Font isn't supported in TTY";
	const f = ffFontInit();
	ffFontInitQt(f, (await ffDetectQt(ff)).font.chars);
	ffStrbufAppend(result.fonts[0], f.pretty);
	ffFontInitPango(f, (await ffDetectGTK2(ff)).font.chars);
	ffStrbufAppend(result.fonts[1], f.pretty);
	ffFontInitPango(f, (await ffDetectGTK3(ff)).font.chars);
	ffStrbufAppend(result.fonts[2], f.pretty);
	ffFontInitPango(f, (await ffDetectGTK4(ff)).font.chars);
	ffStrbufAppend(result.fonts[3], f.pretty);
	generateString(result);
	return null;
}

export async function ffDetectFont(ff: FF, font: FFFontResult): Promise<string | null> {
	const error = await ffDetectFontImpl(ff, font);
	if (error) return error;
	for (let i = 0; i < FF_DETECT_FONT_NUM_FONTS; ++i) if (font.fonts[i].length > 0) return null;
	return 'No fonts found';
}
