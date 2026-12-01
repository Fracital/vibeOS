// fastfetch 2.71.0 src/common/path.h and src/common/impl/path.c (the
// non-Windows branches).
import type { FF } from '../ff';
import { FFstrbuf, ffStrbufAppendS, ffStrbufClear, ffStrbufEnsureEndsWithC, ffStrbufSetNS } from '../FFstrbuf';
import { X_OK } from './io_unix';

export const ffIsAbsolutePath = (path: string): boolean => path[0] === '/';

// null when NAME is executable in a $PATH entry (RESULT holds its path)
export async function ffFindExecutableInPath(ff: FF, name: string, result: FFstrbuf): Promise<string | null> {
	const path = ff.guest.env.PATH;
	if (path === undefined) return '$PATH not set';
	// path.c walks `for (token = path; *token; path = token + 1)`: an empty
	// entry (a leading, doubled or trailing ':') is tried as "/NAME"
	for (let token = 0, p = 0; token < path.length; p = token + 1) {
		token = path.indexOf(':', p);
		if (token < 0) token = path.length;
		ffStrbufSetNS(result, token - p, path.slice(p));
		ffStrbufEnsureEndsWithC(result, '/');
		ffStrbufAppendS(result, name);
		if (!(await ff.guest.access(result.chars, X_OK))) continue;
		return null;
	}
	ffStrbufClear(result);
	return 'Executable not found';
}
