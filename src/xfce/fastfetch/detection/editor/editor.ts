// fastfetch 2.71.0 src/detection/editor/editor.h and editor.c (non-Windows).
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufEqualS, ffStrbufLastIndexC, ffStrbufSet, ffStrbufSetS, ffStrbufStartsWithS, ffStrbufSubstrAfter, ffStrbufSubstrBefore, ffStrbufSubstrBeforeFirstC } from '../../common/FFstrbuf';
import { ffProcessAppendStdOut } from '../../common/impl/processing_linux';
import { ffBinaryExtractStrings } from '../../common/impl/binary_linux';
import { ffFindExecutableInPath, ffIsAbsolutePath } from '../../common/impl/path';
import { ffRealpath } from '../../common/impl/io_unix';
import { ffStrEndsWith } from '../../common/strutil';

export interface FFEditorResult { type: string | null; name: FFstrbuf; exe: FFstrbuf; path: FFstrbuf; version: FFstrbuf }

// the message names the variable that was wrong
const notAnExecutable = (isVisual: boolean): string => (isVisual ? '$VISUAL does not point to an executable' : '$EDITOR does not point to an executable');

// strcspn / strpbrk over the C string
const strcspn = (s: string, reject: string): number => { let i = 0; while (i < s.length && s[i] !== '\0' && !reject.includes(s[i])) i++; return i; };
const strpbrk = (s: string, start: number, accept: string): number => { for (let i = start; i < s.length && s[i] !== '\0'; i++) if (accept.includes(s[i])) return i; return -1; };

export async function ffDetectEditor(ff: FF, result: FFEditorResult): Promise<string | null> {
	let isVisual = true;
	ffStrbufSetS(result.name, ff.guest.env.VISUAL);
	if (!result.name.length) {
		isVisual = false;
		ffStrbufSetS(result.name, ff.guest.env.EDITOR);
	}
	if (!result.name.length) return '$VISUAL or $EDITOR not set';
	result.type = isVisual ? 'Visual' : 'Editor';
	// a shell command line: only the first word names the program (EDITOR="code -w")
	ffStrbufSubstrBefore(result.name, strcspn(result.name.chars, ' \t\n\v\f\r'));
	if (result.name.length === 0) return notAnExecutable(isVisual);
	if (ffIsAbsolutePath(result.name.chars)) ffStrbufSet(result.path, result.name);
	else if ((await ffFindExecutableInPath(ff, result.name.chars, result.path)) !== null) return notAnExecutable(isVisual);
	{
		// an absolute $VISUAL/$EDITOR is only verified here
		const buf = await ffRealpath(ff, result.path.chars);
		if (buf === null) return notAnExecutable(isVisual);
		if (!ffStrEndsWith(buf, '/snap')) ffStrbufSetS(result.path, buf);
	}
	{
		const index = ffStrbufLastIndexC(result.path, '/');
		if (index === result.path.length) return 'Failed to determine the executable name';
		ffStrbufSetS(result.exe, result.path.chars.slice(index + 1));
		if (!result.exe.length) return 'Failed to determine the executable name';
	}
	// found; version probing turned off is no error
	if (!ff.instance.config.general.detectVersion) return null;
	if (ffStrbufEqualS(result.exe, 'nvim')) ffBinaryExtractStrings(result.path.chars, () => true, 'NVIM v0.0.0'.length);
	else if (ffStrbufEqualS(result.exe, 'vim') || ffStrbufStartsWithS(result.exe, 'vim.')) ffBinaryExtractStrings(result.path.chars, () => true, 'VIM - Vi IMproved 0.0'.length);
	else if (ffStrbufEqualS(result.exe, 'nano')) ffBinaryExtractStrings(result.path.chars, () => true, 'GNU nano 0.0'.length);
	if (result.version.length > 0) return null;
	const e = result.exe;
	let param: string;
	if (['nano', 'vim', 'nvim', 'micro', 'emacs', 'hx', 'code', 'pluma', 'sublime_text', 'zeditor'].some(n => ffStrbufEqualS(e, n)) || ffStrbufStartsWithS(e, 'vim.') || ffStrbufStartsWithS(e, 'emacs-')) param = '--version';
	else if (ffStrbufEqualS(e, 'kak') || ffStrbufEqualS(e, 'pico')) param = '-version';
	else if (ffStrbufEqualS(e, 'ne')) param = '-h';
	else return null;
	await ffProcessAppendStdOut(ff, result.version, [result.path.chars, param]);
	if (result.version.length === 0) return null;
	ffStrbufSubstrBeforeFirstC(result.version, '\n');
	const versionStart = strpbrk(result.version.chars, 0, '0123456789');
	if (versionStart >= 0) {
		const versionEnd = strpbrk(result.version.chars, versionStart, ' \t\v\f\r');
		if (versionEnd >= 0) ffStrbufSubstrBefore(result.version, versionEnd);
		if (versionStart !== 0) ffStrbufSubstrAfter(result.version, versionStart - 1);
	}
	return null;
}
