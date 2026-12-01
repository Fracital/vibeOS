// fastfetch 2.71.0 src/common/init.h and src/common/impl/init.c (not _WIN32).
// SIGINT, SIGTERM and SIGQUIT run exitSignalHandler: resetConsole, exit (0);
// the CLI adapter delivers them through ffSignal.
import type { FF } from '../ff';
import { FASTFETCH_TEXT_MODIFIER_RESET } from '../color';
import { ffOptionsInitLogo } from '../../options/logo';
import { ffOptionsInitGeneral } from '../../options/general';
import { ffOptionsInitDisplay } from '../../options/display';
import { ffPlatformInit } from './FFPlatform';

export async function ffInitInstance(ff: FF): Promise<void> {
	// setlocale (LC_TIME, ""): see detection/locale (lcTimeLocale)
	const logo = ffOptionsInitLogo();
	const general = ffOptionsInitGeneral();
	// ffOptionsInitDisplay reads instance only through the guest
	ff.instance = { config: { logo, general, display: undefined! }, state: undefined! };
	ff.instance.config.display = await ffOptionsInitDisplay(ff);
	const platform = await ffPlatformInit(ff);
	ff.instance.state = {
		logoWidth: 0, logoHeight: 0, keysHeight: 0, titleFqdn: false, platform, dynamicInterval: 0,
		logoLineCache: { lines: [], nextLine: 0, rightOffset: 0 },
		logoSpin: { degrees: 0, lastDrawMs: 0, started: false, printed: false, printedWidth: 0, printedHeight: 0 },
	};
}

const DISABLE_LINEWRAP = 'ffDisableLinewrap', HIDE_CURSOR = 'ffHideCursor';
function resetConsole(ff: FF): void {
	if (ff.statics.get(DISABLE_LINEWRAP)) ff.out('\x1b[?7h');
	if (ff.statics.get(HIDE_CURSOR)) ff.out('\x1b[?25h');
	if (ff.instance.state.dynamicInterval > 0) ff.out('\x1b[?1049l');
}
// exitSignalHandler
export function ffSignal(ff: FF): never {
	resetConsole(ff);
	ff.exit(0);
}
export const ffSignalsInstalled = 'ffSignalsInstalled';

export function ffStart(ff: FF): void {
	const display = ff.instance.config.display;
	ff.statics.set(DISABLE_LINEWRAP, display.disableLinewrap && !display.pipe);
	ff.statics.set(HIDE_CURSOR, display.hideCursor && !display.pipe);
	if (display.noBuffer) ff.stdout.setUnbuffered();
	ff.statics.set(ffSignalsInstalled, true);
	if (!display.pipe) ff.out(FASTFETCH_TEXT_MODIFIER_RESET);
	if (ff.statics.get(HIDE_CURSOR)) ff.out('\x1b[?25l');
	if (ff.statics.get(DISABLE_LINEWRAP)) ff.out('\x1b[?7l');
	if (ff.instance.state.dynamicInterval > 0) {
		ff.out('\x1b[?1049h\x1b[H');
		ff.fflush();
	}
}
export const ffFinish = (ff: FF): void => resetConsole(ff);

// ffListFeatures: what the reference wasm build was compiled with
export function ffListFeatures(ff: FF): void {
	ff.out(FF_LIST_FEATURES);
}
// the strings init.c's #if blocks leave in the session's fastfetch.wasm: the
// uapi headers of build-fastfetch-wasm.sh (Linux 6.12.118), threads, and
// <linux/videodev2.h> found; every optional library is off
export const FF_LIST_FEATURES = 'linux-headers 6.12.118\nthreads\nlinux/videodev2\nEmbedded wcwidth\n';
