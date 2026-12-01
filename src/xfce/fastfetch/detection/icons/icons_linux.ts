// fastfetch 2.71.0 src/detection/icons/icons.h and icons_linux.c.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendS, ffStrbufIgnCaseEqualS } from '../../common/FFstrbuf';
import { ffParseGTK } from '../../common/impl/parsing';
import { ffDetectGTK2, ffDetectGTK3, ffDetectGTK4, ffDetectQt } from '../gtk_qt/gtk_qt';
import { ffConnectDisplayServer, FF_WM_PROTOCOL_TTY } from '../displayserver/displayserver';

export interface FFIconsResult { icons1: FFstrbuf; icons2: FFstrbuf }

export async function ffDetectIcons(ff: FF, result: FFIconsResult): Promise<string | null> {
	const wmde = await ffConnectDisplayServer(ff);
	if (ffStrbufIgnCaseEqualS(wmde.wmProtocolName, FF_WM_PROTOCOL_TTY)) return "Icons aren't supported in TTY";
	const plasma = (await ffDetectQt(ff)).icons;
	const gtk2 = (await ffDetectGTK2(ff)).icons;
	const gtk3 = (await ffDetectGTK3(ff)).icons;
	const gtk4 = (await ffDetectGTK4(ff)).icons;
	if (plasma.length === 0 && gtk2.length === 0 && gtk3.length === 0 && gtk4.length === 0) return 'No icons could be found';
	ffParseGTK(result.icons2, gtk2, gtk3, gtk4);
	if (plasma.length > 0) {
		ffStrbufAppend(result.icons1, plasma);
		ffStrbufAppendS(result.icons1, ' [Qt]');
	}
	return null;
}
