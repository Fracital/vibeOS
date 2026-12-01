// fastfetch 2.71.0 src/detection/locale/locale.h and locale_linux.c.
import type { FF } from '../../common/ff';
import { type FFstrbuf, ffStrbufAppendS } from '../../common/FFstrbuf';

// setlocale (LC_TIME, nullptr) after init.c's setlocale (LC_TIME, ""), as
// Emscripten's musl (src/locale/locale_map.c __get_locale, setlocale.c)
// answers it: the name is LC_ALL, LC_TIME, LANG or "C.UTF-8"; one with a
// leading dot, a slash or more than LOCALE_NAME_MAX (23) bytes becomes
// "C.UTF-8"; the built-in C, C.UTF-8 and POSIX have no map, and a category
// without a map reads back as "C".
export function lcTimeLocale(ff: FF): string {
	const env = ff.guest.env;
	let val = (env.LC_ALL || env.LC_TIME || env.LANG || 'C.UTF-8');
	let n = 0;
	while (n < 23 && n < val.length && val[n] !== '/') n++;
	if (val[0] === '.' || n < val.length) val = 'C.UTF-8';
	const builtin = val === 'C' || val === 'C.UTF-8' || val === 'POSIX';
	if (builtin) return 'C';
	return val.slice(0, n);
}
export async function ffDetectLocale(ff: FF, result: FFstrbuf): Promise<string | null> {
	ffStrbufAppendS(result, ff.guest.env.LC_ALL);
	if (result.length > 0) return null;
	ffStrbufAppendS(result, ff.guest.env.LANG);
	if (result.length > 0) return null;
	ffStrbufAppendS(result, lcTimeLocale(ff));
	if (result.length > 0) return null;
	return 'Failed to detect locale';
}
