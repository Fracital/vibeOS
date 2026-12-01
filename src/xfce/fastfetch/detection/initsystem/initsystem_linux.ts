// fastfetch 2.71.0 src/detection/initsystem/initsystem.h and
// initsystem_linux.c (Linux, not Android).
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufEndsWithS, ffStrbufEqualS, ffStrbufFirstIndexC, ffStrbufNextIndexC, ffStrbufSetS, ffStrbufStartsWithS, ffStrbufSubstrAfter, ffStrbufSubstrAfterFirstC, ffStrbufSubstrAfterLastC, ffStrbufSubstrBefore, ffStrbufSubstrBeforeFirstC, ffStrbufTrimRight } from '../../common/FFstrbuf';
import { ffProcessAppendStdOut, ffProcessGetBasicInfoLinux, ffProcessGetInfoLinux } from '../../common/impl/processing_linux';
import { ffBinaryExtractStrings } from '../../common/impl/binary_linux';
import { ffRealpath } from '../../common/impl/io_unix';

export interface FFInitSystemResult { name: FFstrbuf; exe: FFstrbuf; version: FFstrbuf; pid: number }

// basename (3) of musl
function basename(path: string): string {
	if (path === '') return '.';
	let end = path.length;
	while (end > 1 && path[end - 1] === '/') end--;
	return path.slice(path.lastIndexOf('/', end - 1) + 1, end) || '/';
}

export async function ffDetectInitSystem(ff: FF, result: FFInitSystemResult): Promise<string | null> {
	const info = await ffProcessGetBasicInfoLinux(ff, result.pid | 0, result.name, false);
	if (info.error) return info.error;
	// /proc/1/exe is not readable on Linux
	await ffProcessGetInfoLinux(ff, result.pid | 0, result.name, result.exe, null);
	if (result.exe.chars[0] === '/') {
		// /sbin/init may be a symlink on old systems
		const buf = await ffRealpath(ff, result.exe.chars);
		if (buf !== null) {
			ffStrbufSetS(result.exe, buf);
			ffStrbufSetS(result.name, basename(result.exe.chars));
		}
	}
	if (ff.instance.config.general.detectVersion) {
		const v = result.version;
		if (ffStrbufEqualS(result.name, 'systemd')) {
			ffBinaryExtractStrings(result.exe.chars, () => true, 'systemd 0.0 running in x'.length);
			if (v.length === 0) {
				// the exe path, in case another systemd is installed
				if ((await ffProcessAppendStdOut(ff, v, [ffStrbufEndsWithS(result.exe, '/systemd') ? result.exe.chars : 'systemctl', '--version'])) === null && v.length) {
					const iStart = ffStrbufFirstIndexC(v, '(');
					if (iStart < v.length) {
						const iEnd = ffStrbufNextIndexC(v, iStart + 1, ')');
						ffStrbufSubstrBefore(v, iEnd);
						ffStrbufSubstrAfter(v, iStart);
					}
				}
			}
		} else if (ffStrbufEqualS(result.name, 'dinit')) {
			if ((await ffProcessAppendStdOut(ff, v, [ffStrbufEndsWithS(result.exe, '/dinit') ? result.exe.chars : 'dinit', '--version'])) === null && v.length) {
				// Dinit version 0.18.0.
				ffStrbufSubstrBeforeFirstC(v, '\n');
				ffStrbufTrimRight(v, '.');
				ffStrbufSubstrAfterLastC(v, ' ');
			}
		} else if (ffStrbufEqualS(result.name, 'shepherd')) {
			if ((await ffProcessAppendStdOut(ff, v, [ffStrbufEndsWithS(result.exe, '/shepherd') ? result.exe.chars : 'shepherd', '--version'])) === null && v.length) {
				// shepherd (GNU Shepherd) 1.0.6; the first line may lack the version
				if (!ffStrbufStartsWithS(v, 'shepherd')) ffStrbufSubstrAfterFirstC(v, '\n');
				ffStrbufSubstrBeforeFirstC(v, '\n');
				ffStrbufSubstrAfterLastC(v, ' ');
			}
		}
	}
	return null;
}
