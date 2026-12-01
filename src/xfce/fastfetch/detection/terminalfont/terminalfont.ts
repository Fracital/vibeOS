// fastfetch 2.71.0 src/detection/terminalfont/terminalfont.h and
// terminalfont.c (the non-Apple, non-Windows branches). The platform part is
// terminalfont_linux.ts.
import type { FF } from '../../common/ff';
import {
	FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendS, ffStrbufClear, ffStrbufEndsWithS, ffStrbufEqual, ffStrbufFirstIndexS, ffStrbufIgnCaseEqualS,
	ffStrbufLines, ffStrbufNextIndexS, ffStrbufReplaceAllC, ffStrbufSet, ffStrbufSetS, ffStrbufSetStatic, ffStrbufStartsWithC, ffStrbufStartsWithIgnCaseS, ffStrbufSubstrAfterFirstC,
	ffStrbufSubstrBefore, ffStrbufSubstrBeforeFirstC, ffStrbufSubstrBeforeLastC, ffStrbufTrim, ffStrbufTrimLeft, ffStrbufTrimRight, ffStrbufTrimSpace,
} from '../../common/FFstrbuf';
import { ffFontInit, ffFontInitCopy, ffFontInitMoveValues, ffFontInitValues, type FFfont } from '../../common/impl/font';
import { ffAppendFileBuffer, ffGetTerminalResponse } from '../../common/impl/io_unix';
import { ffParsePropFileConfigValues, ffParsePropFileValue, ffParsePropLine, ffParsePropLines } from '../../common/impl/properties';
import { ffProcessAppendStdOut } from '../../common/impl/processing_linux';
import { isxdigit } from '../../common/libc';
import { ffDetectTerminal, type FFTerminalResult } from '../terminalshell/terminalshell';
import { ffDetectTerminalFontPlatform } from './terminalfont_linux';

const FASTFETCH_TARGET_DIR_ETC = '/etc';

export interface FFTerminalFontResult { error: FFstrbuf; font: FFfont; fallback: FFfont }
export const ffTerminalFontResultInit = (): FFTerminalFontResult => ({ error: new FFstrbuf(), font: ffFontInit(), fallback: ffFontInit() });

async function detectAlacritty(ff: FF, terminalFont: FFTerminalFontResult): Promise<void> {
	const fontNormal = new FFstrbuf(), fontFamily = new FFstrbuf(), fontStyle = new FFstrbuf(), fontSize = new FFstrbuf();
	const fontQueryToml = [{ start: 'normal =', buffer: fontNormal }, { start: 'family =', buffer: fontFamily }, { start: 'size =', buffer: fontSize }];
	// alacritty parses config files in this order
	for (const file of ['alacritty/alacritty.toml', 'alacritty.toml', '.alacritty.toml']) if (await ffParsePropFileConfigValues(ff, file, fontQueryToml)) break;
	if (fontNormal.length > 0) {
		// `normal` wins over `family`: { family = "Fira Code", style = "Medium" }
		ffStrbufClear(fontFamily);
		ffStrbufTrimSpace(fontNormal);
		ffStrbufTrimRight(fontNormal, '}');
		ffStrbufTrimLeft(fontNormal, '{');
		ffStrbufTrimSpace(fontNormal);
		ffStrbufReplaceAllC(fontNormal, ',', '\n'); // assumes no commas in font names
		ffParsePropLines(fontNormal.chars, 'family =', fontFamily);
		ffParsePropLines(fontNormal.chars, 'style =', fontStyle);
	}
	if (fontFamily.length === 0) ffStrbufSetStatic(fontFamily, 'monospace');
	if (fontStyle.length === 0) ffStrbufSetStatic(fontStyle, 'Regular');
	if (fontSize.length === 0) ffStrbufSetStatic(fontSize, '11.25');
	ffFontInitMoveValues(terminalFont.font, fontFamily, fontSize, fontStyle);
}

async function parseGhosttyConfig(ff: FF, path: FFstrbuf, fontName: FFstrbuf, fontNameFallback: FFstrbuf, fontSize: FFstrbuf, configFiles: FFstrbuf[]): Promise<void> {
	// the most `config-file` directives followed, against runaway includes
	const FF_GHOSTTY_MAX_CONFIG_FILES = 16;
	const buffer = new FFstrbuf();
	let temp = new FFstrbuf();
	if (!(await ffAppendFileBuffer(ff, path.chars, buffer))) {
		if (ffStrbufEndsWithS(path, '.ghostty')) {
			const ok = await ffAppendFileBuffer(ff, path.chars.slice(0, path.length - '.ghostty'.length), buffer);
			if (!ok) return;
		} else return;
	}
	for (const line of ffStrbufLines(buffer)) {
		if (ffParsePropLine(line, 'font-family =', temp)) {
			// Ghostty appends to a fallback list; an empty value resets it
			if (temp.length === 0) { ffStrbufClear(fontName); ffStrbufClear(fontNameFallback); }
			else if (fontName.length === 0) ffStrbufSet(fontName, temp);
			else if (fontNameFallback.length === 0) ffStrbufSet(fontNameFallback, temp);
			ffStrbufClear(temp);
		} else if (ffParsePropLine(line, 'font-size =', temp)) {
			// the latter overrides the former
			fontSize.chars = temp.chars;
			temp = new FFstrbuf();
		} else if (ffParsePropLine(line, 'config-file =', temp)) {
			// a leading `?` only silences a missing file, which is skipped either way
			ffStrbufTrimLeft(temp, '?');
			ffStrbufTrim(temp, '"');
			if (temp.length === 0) continue;
			if (!ffStrbufStartsWithC(temp, '/')) {
				// relative to the file holding the directive
				const absolutePath = new FFstrbuf(path.chars);
				ffStrbufSubstrBeforeLastC(absolutePath, '/');
				ffStrbufAppendC(absolutePath, '/');
				ffStrbufAppend(absolutePath, temp);
				temp = absolutePath;
			}
			// each file loads once, which also breaks include cycles
			let loaded = ffStrbufEqual(temp, path);
			if (!loaded) loaded = configFiles.some(it => ffStrbufEqual(it, temp));
			if (!loaded && configFiles.length < FF_GHOSTTY_MAX_CONFIG_FILES) configFiles.push(new FFstrbuf(temp.chars));
			ffStrbufClear(temp);
		}
	}
}

async function detectGhostty(ff: FF, terminalFont: FFTerminalFontResult, configPathUnix: string): Promise<void> {
	const configPath = new FFstrbuf(), fontName = new FFstrbuf(), fontNameFallback = new FFstrbuf(), fontSize = new FFstrbuf();
	const configFiles: FFstrbuf[] = [];
	const configDirs = ff.instance.state.platform.configDirs;
	if (configDirs.length > 0) {
		ffStrbufSet(configPath, configDirs[0]);
		ffStrbufAppendS(configPath, configPathUnix);
		await parseGhosttyConfig(ff, configPath, fontName, fontNameFallback, fontSize, configFiles);
	}
	// `config-file` includes apply after all root config files, in the order found
	for (let i = 0; i < configFiles.length; ++i) {
		ffStrbufSet(configPath, configFiles[i]);
		await parseGhosttyConfig(ff, configPath, fontName, fontNameFallback, fontSize, configFiles);
	}
	if (fontName.length === 0) ffStrbufAppendS(fontName, 'JetBrainsMono Nerd Font');
	if (fontSize.length === 0) ffStrbufAppendS(fontSize, '12');
	ffFontInitValues(terminalFont.font, fontName.chars, fontSize.chars);
	if (fontNameFallback.length > 0) ffFontInitValues(terminalFont.fallback, fontNameFallback.chars, null);
}

async function detectTTY(ff: FF, terminalFont: FFTerminalFontResult): Promise<void> {
	const fontName = new FFstrbuf();
	await ffParsePropFileValue(ff, FASTFETCH_TARGET_DIR_ETC + '/vconsole.conf', 'Font =', fontName);
	if (fontName.length === 0) {
		ffStrbufAppendS(fontName, 'VGA default kernel font ');
		await ffProcessAppendStdOut(ff, fontName, ['showconsolefont', '--info']);
		ffStrbufTrimRight(fontName, ' ');
	}
	if (fontName.length > 0) ffFontInitCopy(terminalFont.font, fontName.chars);
	else ffStrbufAppendS(terminalFont.error, "Couldn't find Font in " + FASTFETCH_TARGET_DIR_ETC + '/vconsole.conf');
}

// "\eP1+r%*[^=]=%511[^\e]\e\\\eP1+r%*[^=]=%511[^\e]\e\\": the fields converted
function scanKittyFontReply(reply: string, out: string[]): number {
	let i = 0, n = 0;
	for (let k = 0; k < 2; k++) {
		if (k) {
			if (!reply.startsWith('\x1b\\', i)) return n;
			i += 2;
		}
		if (!reply.startsWith('\x1bP1+r', i)) return n;
		i += 5;
		const st = i;
		while (i < reply.length && reply[i] !== '=') i++;
		if (i === st || reply[i] !== '=') return n;
		i++;
		const st2 = i;
		while (i < reply.length && reply[i] !== '\x1b' && i - st2 < 511) i++;
		if (i === st2) return n;
		out[n++] = reply.slice(st2, i);
	}
	return n;
}

function decodeHex(hex: string, out: FFstrbuf): void {
	for (let p = 0; p + 1 < hex.length; p += 2) {
		if (isxdigit(hex[p])) {
			const m = /^[0-9a-fA-F]{1,2}/.exec(hex.slice(p, p + 2))!;
			ffStrbufAppendC(out, String.fromCharCode(parseInt(m[0], 16) & 0xff));
		}
	}
}

async function detectKitty(ff: FF, exe: FFstrbuf, result: FFTerminalFontResult): Promise<boolean> {
	const fontName = new FFstrbuf(), fontSize = new FFstrbuf();
	const hex = ['', ''];
	// fastfetch discussion #1030: kitty-query-font_family;kitty-query-font_size
	if ((await ffGetTerminalResponse(ff, '\x1bP+q6b697474792d71756572792d666f6e745f66616d696c79;6b697474792d71756572792d666f6e745f73697a65\x1b\\', reply => scanKittyFontReply(reply, hex), 2)) === null && hex[0] && hex[1]) {
		decodeHex(hex[0], fontName);
		decodeHex(hex[1], fontSize);
	} else {
		const buf = new FFstrbuf();
		if (!(await ffProcessAppendStdOut(ff, buf, [exe.chars, '+kitten', 'query-terminal']))) {
			ffParsePropLines(buf.chars, 'font_family: ', fontName);
			ffParsePropLines(buf.chars, 'font_size: ', fontSize);
		} else {
			await ffParsePropFileConfigValues(ff, 'kitty/kitty.conf', [{ start: 'font_family ', buffer: fontName }, { start: 'font_size ', buffer: fontSize }]);
			if (fontName.length === 0) ffStrbufSetS(fontName, 'monospace');
			if (fontSize.length === 0) ffStrbufSetS(fontSize, '11.0');
		}
	}
	ffFontInitValues(result.font, fontName.chars, fontSize.chars);
	return true;
}

async function detectWezterm(ff: FF, exe: FFstrbuf, result: FFTerminalFontResult): Promise<boolean> {
	const cli = new FFstrbuf(exe.chars);
	ffStrbufSubstrBeforeLastC(cli, '-');
	const fontName = new FFstrbuf();
	ffStrbufSetS(result.error, await ffProcessAppendStdOut(ff, fontName, [cli.chars, 'ls-fonts', '--text', 'a']));
	if (result.error.length) return false;
	// ... glyph=a,180  wezterm.font("JetBrains Mono", {weight="Regular", ...})
	ffStrbufSubstrAfterFirstC(fontName, '"');
	ffStrbufSubstrBeforeFirstC(fontName, '"');
	if (!fontName.length) return false;
	ffFontInitCopy(result.font, fontName.chars);
	return true;
}

async function detectTabby(ff: FF, result: FFTerminalFontResult): Promise<boolean> {
	const fontName = new FFstrbuf(), fontSize = new FFstrbuf();
	if (!(await ffParsePropFileConfigValues(ff, 'tabby/config.yaml', [{ start: 'font: ', buffer: fontName }, { start: 'fontSize: ', buffer: fontSize }]))) return false;
	if (fontName.length === 0) ffStrbufSetS(fontName, 'monospace');
	if (fontSize.length === 0) ffStrbufSetS(fontSize, '14');
	ffFontInitValues(result.font, fontName.chars, fontSize.chars);
	return true;
}

async function detectContour(ff: FF, exe: FFstrbuf, result: FFTerminalFontResult): Promise<boolean> {
	const buf = new FFstrbuf();
	if (await ffProcessAppendStdOut(ff, buf, [exe.chars, 'font-locator'])) {
		ffStrbufAppendS(result.error, '`contour font-locator` failed');
		return false;
	}
	// Font description      : (family=Sarasa Term SC Nerd weight=Regular slant=Roman ...)
	const marker = 'Font description      : (family=';
	let index = ffStrbufFirstIndexS(buf, marker);
	if (index >= buf.length) return false;
	index += marker.length;
	ffStrbufSubstrBefore(buf, ffStrbufNextIndexS(buf, index, ' weight='));
	ffFontInitCopy(result.font, buf.chars.slice(index));
	return true;
}

async function detectRio(ff: FF, terminalFont: FFTerminalFontResult): Promise<boolean> {
	const fontName = new FFstrbuf(), fontSize = new FFstrbuf();
	await ffParsePropFileConfigValues(ff, 'rio/config.toml', [{ start: 'family =', buffer: fontName }, { start: 'size =', buffer: fontSize }]);
	if (fontName.length === 0) ffStrbufAppendS(fontName, 'Cascadia Code');
	if (fontSize.length === 0) ffStrbufAppendS(fontSize, '18');
	ffFontInitValues(terminalFont.font, fontName.chars, fontSize.chars);
	return true;
}

async function detectTerminalFontCommon(ff: FF, terminal: FFTerminalResult, terminalFont: FFTerminalFontResult): Promise<boolean> {
	const sw = (n: string) => ffStrbufStartsWithIgnCaseS(terminal.processName, n);
	if (sw('alacritty')) await detectAlacritty(ff, terminalFont);
	else if (sw('wezterm-gui')) await detectWezterm(ff, terminal.exe, terminalFont);
	else if (sw('tabby')) await detectTabby(ff, terminalFont);
	else if (sw('contour')) await detectContour(ff, terminal.exe, terminalFont);
	else if (sw('ghostty')) await detectGhostty(ff, terminalFont, 'ghostty/config.ghostty');
	else if (sw('Muxy')) await detectGhostty(ff, terminalFont, 'muxy/ghostty.conf');
	else if (sw('rio')) await detectRio(ff, terminalFont);
	else if (ffStrbufStartsWithIgnCaseS(terminal.exe, '/dev/pts/')) ffStrbufAppendS(terminalFont.error, 'Terminal font detection is not supported on PTS');
	else if (ffStrbufIgnCaseEqualS(terminal.processName, 'kitty')) await detectKitty(ff, terminal.exe, terminalFont);
	else if (ffStrbufStartsWithIgnCaseS(terminal.exe, '/dev/tty')) await detectTTY(ff, terminalFont);
	else return false;
	return true;
}

export async function ffDetectTerminalFont(ff: FF, result: FFTerminalFontResult): Promise<boolean> {
	const terminal = await ffDetectTerminal(ff);
	if (terminal.processName.length === 0) ffStrbufAppendS(result.error, 'Terminal font needs successful terminal detection');
	else if (!(await detectTerminalFontCommon(ff, terminal, result))) await ffDetectTerminalFontPlatform(ff, terminal, result);
	if (result.error.length === 0 && result.font.pretty.length === 0) ffStrbufAppendF(result.error, 'Unknown terminal: %s', terminal.processName.chars);
	return result.error.length === 0;
}

