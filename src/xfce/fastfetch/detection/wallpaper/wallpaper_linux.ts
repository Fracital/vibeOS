// fastfetch 2.71.0 src/detection/wallpaper/wallpaper.h and wallpaper_linux.c.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendNS, ffStrbufAppendS, ffStrbufEqualS, ffStrbufIgnCaseEqualS, ffStrbufRemoveStrings, ffStrbufStartsWithS, ffStrbufSubstrBefore } from '../../common/FFstrbuf';
import { ffReadFileBuffer } from '../../common/impl/io_unix';
import { cstr } from '../../common/libc';
import { ffDetectGTK4, ffDetectQt } from '../gtk_qt/gtk_qt';
import { ffConnectDisplayServer, FF_WM_PRETTY_COSMIC_COMP } from '../displayserver/displayserver';

async function detectCosmicComp(ff: FF, result: FFstrbuf): Promise<string | null> {
	const path = new FFstrbuf(ff.instance.state.platform.configDirs[0]?.chars ?? '');
	ffStrbufAppendS(path, 'cosmic/com.system76.CosmicBackground/v1/');
	const basePathLength = path.length;
	const backgrounds = new FFstrbuf();
	ffStrbufAppendS(path, 'backgrounds');
	let sharedWallpaper = true;
	const monitorName = new FFstrbuf();
	if (await ffReadFileBuffer(ff, path.chars, backgrounds)) {
		const cleaned = new FFstrbuf(backgrounds.chars);
		ffStrbufRemoveStrings(cleaned, [' ', '\n', '\r', '\t']);
		if (!ffStrbufEqualS(cleaned, '[]')) {
			const b = cstr(backgrounds.chars);
			const firstQuote = b.indexOf('"');
			if (firstQuote >= 0) {
				const secondQuote = b.indexOf('"', firstQuote + 1);
				if (secondQuote >= 0 && secondQuote > firstQuote + 1) {
					ffStrbufAppendNS(monitorName, secondQuote - firstQuote - 1, b.slice(firstQuote + 1));
					sharedWallpaper = false;
				}
			}
		}
	}
	ffStrbufSubstrBefore(path, basePathLength);
	if (sharedWallpaper) ffStrbufAppendS(path, 'all');
	else { ffStrbufAppendS(path, 'output.'); ffStrbufAppend(path, monitorName); }
	const output = new FFstrbuf();
	if (!(await ffReadFileBuffer(ff, path.chars, output))) return 'Failed to read COSMIC wallpaper config';
	const o = cstr(output.chars);
	const sourceStart = o.indexOf('source:');
	if (sourceStart < 0) return "COSMIC wallpaper config doesn't contain source";
	let pathStart = o.indexOf('Path(', sourceStart);
	if (pathStart < 0) return 'COSMIC wallpaper source is not a Path value';
	pathStart += 'Path('.length;
	while (o[pathStart] === ' ' || o[pathStart] === '\t') ++pathStart;
	if (o[pathStart] !== "'" && o[pathStart] !== '"') return 'COSMIC wallpaper Path format is invalid';
	const quote = o[pathStart];
	++pathStart;
	const pathEnd = o.indexOf(quote, pathStart);
	if (pathEnd < 0 || pathEnd === pathStart) return 'COSMIC wallpaper path is empty';
	ffStrbufAppendNS(result, pathEnd - pathStart, o.slice(pathStart));
	return null;
}

export async function ffDetectWallpaper(ff: FF, result: FFstrbuf): Promise<string | null> {
	const wm = await ffConnectDisplayServer(ff);
	if (ffStrbufIgnCaseEqualS(wm.wmPrettyName, FF_WM_PRETTY_COSMIC_COMP)) return detectCosmicComp(ff, result);
	let wallpaper: FFstrbuf | null = null;
	const gtk = await ffDetectGTK4(ff);
	if (gtk.wallpaper.length) wallpaper = gtk.wallpaper;
	else {
		const qt = await ffDetectQt(ff);
		if (qt.wallpaper.length) wallpaper = qt.wallpaper;
	}
	if (!wallpaper) return 'Failed to detect the current wallpaper path';
	if (ffStrbufStartsWithS(wallpaper, 'file:///')) ffStrbufAppendS(result, wallpaper.chars.slice('file://'.length));
	else ffStrbufAppend(result, wallpaper);
	return null;
}
