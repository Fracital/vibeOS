// fastfetch 2.71.0 src/detection/theme/theme.h and theme_linux.c.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendNS, ffStrbufAppendS, ffStrbufIgnCaseEqualS, ffStrbufStartsWithIgnCase, ffStrbufTrim } from '../../common/FFstrbuf';
import { ffParseGTK } from '../../common/impl/parsing';
import { ffDetectGTK2, ffDetectGTK3, ffDetectGTK4, ffDetectQt } from '../gtk_qt/gtk_qt';
import { ffConnectDisplayServer, FF_WM_PROTOCOL_TTY } from '../displayserver/displayserver';

export interface FFThemeResult { theme1: FFstrbuf; theme2: FFstrbuf }

export async function ffDetectTheme(ff: FF, result: FFThemeResult): Promise<string | null> {
	const wmde = await ffConnectDisplayServer(ff);
	if (ffStrbufIgnCaseEqualS(wmde.wmProtocolName, FF_WM_PROTOCOL_TTY)) return "Theme isn't supported in TTY";
	const plasma = await ffDetectQt(ff);
	const gtk2 = (await ffDetectGTK2(ff)).theme;
	const gtk3 = (await ffDetectGTK3(ff)).theme;
	const gtk4 = (await ffDetectGTK4(ff)).theme;
	if (plasma.widgetStyle.length === 0 && plasma.colorScheme.length === 0 && gtk2.length === 0 && gtk3.length === 0 && gtk4.length === 0) return 'No themes found';
	ffParseGTK(result.theme2, gtk2, gtk3, gtk4);
	const plasmaColorPretty = new FFstrbuf();
	if (ffStrbufStartsWithIgnCase(plasma.colorScheme, plasma.widgetStyle)) ffStrbufAppendNS(plasmaColorPretty, plasma.colorScheme.length - plasma.widgetStyle.length, plasma.colorScheme.chars.slice(plasma.widgetStyle.length));
	else ffStrbufAppend(plasmaColorPretty, plasma.colorScheme);
	ffStrbufTrim(plasmaColorPretty, ' ');
	if (plasma.widgetStyle.length > 0) {
		ffStrbufAppend(result.theme1, plasma.widgetStyle);
		if (plasma.colorScheme.length > 0) {
			ffStrbufAppendS(result.theme1, ' (');
			ffStrbufAppend(result.theme1, plasmaColorPretty.length > 0 ? plasmaColorPretty : plasma.colorScheme);
			ffStrbufAppendC(result.theme1, ')');
		}
	} else if (plasma.colorScheme.length > 0) ffStrbufAppend(result.theme1, plasmaColorPretty.length > 0 ? plasmaColorPretty : plasma.colorScheme);
	if (plasma.widgetStyle.length > 0 || plasma.colorScheme.length > 0) ffStrbufAppendS(result.theme1, ' [Qt]');
	return null;
}
