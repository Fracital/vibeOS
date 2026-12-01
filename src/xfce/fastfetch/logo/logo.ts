// fastfetch 2.71.0 src/logo/logo.h and src/logo/logo.c, with FF_HAVE_IMAGE_LOGO.
import type { FF } from '../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendNC, ffStrbufAppendNS, ffStrbufAppendS, ffStrbufClear, ffStrbufContainC, ffStrbufEndsWithIgnCaseS, ffStrbufEqualS, ffStrbufFirstIndexC, ffStrbufIgnCaseEqualS, ffStrbufNextIndexC, ffStrbufSet, ffStrbufSetF, ffStrbufSetNS, ffStrbufSetStatic, ffStrbufInitMove } from '../common/FFstrbuf';
import { FASTFETCH_TEXT_MODIFIER_BOLT, FASTFETCH_TEXT_MODIFIER_RESET } from '../common/color';
import { FASTFETCH_LOGO_MAX_COLORS, FFLogoPosition, FFLogoType } from '../common/instance';
import { ffCharIsDigit, ffUtf8CharLenWidth } from '../common/strutil';
import { isalpha, sprintf, strncasecmp, toupper } from '../common/libc';
import { ffPrintCharTimes, ffStrbufPutTo } from '../common/impl/printing';
import { ffAppendFileBuffer, ffAppendStdinBuffer, ffGetTerminalResponse, ffIsTerminal, ffPathExists, ffPathExpandEnv, FF_PATHTYPE_FILE } from '../common/impl/io_unix';
import { ffProcessAppendStdOut } from '../common/impl/processing_linux';
import { ffLogoBuiltins, ffLogoUnknown, type FFlogo } from './builtinData';
import { ffDetectOS } from '../detection/os/os';
import { ffDetectTerminal } from '../detection/terminalshell/terminalshell';
import { ffDetectTerminalSize } from '../detection/terminalsize/terminalsize';
import { ffDetectMedia } from '../detection/media/media';
import { ffSpinLogoPrint } from './spin/spin';
import { ffLogoPrintImageIfExists } from './image/image';
import type { FFLogoCachedLine, FFLogoLineCacheState } from '../common/instance';

export const FF_LOGO_LINE_TYPE_NORMAL = 0;
export const FF_LOGO_LINE_TYPE_SMALL_BIT = 1 << 0;
export const FF_LOGO_LINE_TYPE_ALTER_BIT = 1 << 1;
export enum FFLogoSize { UNKNOWN, NORMAL, SMALL }
export const FF_LOGO_AUTO_MIN_INFO_WIDTH = 32;
export type { FFlogo };

export function ffLogoSelectPosition(configured: FFLogoPosition, terminalColumns: number, logoWidth: number): FFLogoPosition {
	if (configured !== FFLogoPosition.AUTO) return configured;
	if (terminalColumns === 0) return FFLogoPosition.LEFT;
	return logoWidth <= terminalColumns && terminalColumns - logoWidth >= FF_LOGO_AUTO_MIN_INFO_WIDTH ? FFLogoPosition.LEFT : FFLogoPosition.TOP;
}

export async function ffLogoResolveAutoPosition(ff: FF, logoWidth: number): Promise<void> {
	const options = ff.instance.config.logo;
	if (options.position !== FFLogoPosition.AUTO) return;
	let terminalColumns = 0;
	if (ffIsTerminal(ff, 1)) {
		const size = await ffDetectTerminalSize(ff, true);
		if (size) terminalColumns = size.columns;
	}
	options.position = ffLogoSelectPosition(FFLogoPosition.AUTO, terminalColumns, logoWidth);
}

function logoLineCacheClear(cache: FFLogoLineCacheState): void {
	cache.lines = [];
	cache.nextLine = 0;
	cache.rightOffset = 0;
}
function logoLineCachePush(ff: FF, chars: FFstrbuf | null, width: number, cache: FFLogoLineCacheState): void {
	const line: FFLogoCachedLine = { chars: new FFstrbuf(), width };
	if (width > 0) {
		line.chars.chars = chars!.chars;
		if (!ff.instance.config.display.pipe) ffStrbufAppendS(line.chars, FASTFETCH_TEXT_MODIFIER_RESET);
	}
	cache.lines.push(line);
}

async function logoLineCacheBuild(ff: FF, cache: FFLogoLineCacheState, data: string, doColorReplacement: boolean): Promise<void> {
	const options = ff.instance.config.logo;
	const display = ff.instance.config.display;
	const keepCarryColor = options.type !== FFLogoType.IMAGE_CHAFA;
	logoLineCacheClear(cache);
	let maxLineWidth = options.width;
	let parsedHeight = 0;
	const carryColor = new FFstrbuf();
	if (keepCarryColor && doColorReplacement && !display.pipe) ffStrbufSetF(carryColor, '\x1b[%sm', options.colors[0].chars);
	for (let i = 0; i < options.paddingTop; ++i) logoLineCachePush(ff, null, 0, cache);
	// C walks a NUL terminated string
	data = data.split('\0')[0];
	let p = 0;
	const at = (k: number): string => data[p + k] ?? '\0';
	if (data.length > 0) {
		for (;;) {
			const line = new FFstrbuf();
			let lineWidth = 0;
			if (!display.pipe && display.brightColor) ffStrbufAppendS(line, FASTFETCH_TEXT_MODIFIER_BOLT);
			if (keepCarryColor && carryColor.length > 0) ffStrbufAppend(line, carryColor);
			if (options.position !== FFLogoPosition.RIGHT && options.paddingLeft > 0) {
				ffStrbufAppendNC(line, options.paddingLeft, ' ');
				lineWidth += options.paddingLeft;
			}
			while (at(0) !== '\0' && at(0) !== '\n' && !(at(0) === '\r' && at(1) === '\n')) {
				if (at(0) === '\t') { ffStrbufAppendNC(line, 4, ' '); lineWidth += 4; ++p; continue; }
				if (at(0) === '\x1b' && at(1) === '[') {
					const start = p;
					p += 2;
					while (ffCharIsDigit(at(0)) || at(0) === ';') ++p;
					if (at(0).charCodeAt(0) < 0x80 && at(0) !== '\0') {
						++p;
						const escLen = p - start;
						ffStrbufAppendNS(line, escLen, data.slice(start));
						if (keepCarryColor && data[start + escLen - 1] === 'm') ffStrbufSetNS(carryColor, escLen, data.slice(start));
						continue;
					}
					// isascii ('\0') is true in C: the NUL is consumed as the final byte
					if (at(0) === '\0') {
						++p;
						const escLen = p - start;
						ffStrbufAppendNS(line, escLen - 1, data.slice(start));
						break;
					}
					lineWidth += p - start - 1;
				}
				if (doColorReplacement && at(0) === '$') {
					++p;
					if (at(0) === '$' || at(0) === '\0' || at(0) === '\n' || at(0) === '\r') {
						ffStrbufAppendC(line, '$');
						++lineWidth;
						if (at(0) === '$') ++p;
						continue;
					}
					if (!display.pipe) {
						const index = at(0).charCodeAt(0) - 49;
						if (index >= 0 && index < FASTFETCH_LOGO_MAX_COLORS) {
							if (keepCarryColor) {
								ffStrbufSetF(carryColor, '\x1b[%sm', options.colors[index].chars);
								ffStrbufAppend(line, carryColor);
							} else ffStrbufAppendF(line, '\x1b[%sm', options.colors[index].chars);
							++p;
							continue;
						}
						ffStrbufAppendC(line, '$');
						++lineWidth;
					} else { ++p; continue; }
				}
				const [bytes, charWidth] = ffUtf8CharLenWidth(data, p);
				lineWidth += charWidth;
				for (let i = 0; i < bytes; ++i) {
					if (at(0) === '\0') break;
					ffStrbufAppendC(line, at(0));
					++p;
				}
			}
			logoLineCachePush(ff, line, lineWidth, cache);
			if (lineWidth > maxLineWidth) maxLineWidth = lineWidth;
			if (at(0) === '\n' || (at(0) === '\r' && at(1) === '\n')) {
				if (at(0) === '\r') ++p;
				++p;
				++parsedHeight;
				continue;
			}
			break;
		}
	}
	if (options.type !== FFLogoType.IMAGE_CHAFA && options.height > parsedHeight) parsedHeight = options.height;
	await ffLogoResolveAutoPosition(ff, maxLineWidth + options.paddingRight);
	const state = ff.instance.state;
	state.logoHeight = options.paddingTop + parsedHeight;
	state.logoWidth = options.position === FFLogoPosition.LEFT ? maxLineWidth + options.paddingRight : 0;
	const totalLines = state.logoHeight + 1;
	while (cache.lines.length < totalLines) logoLineCachePush(ff, null, 0, cache);
	cache.nextLine = 0;
	cache.rightOffset = (maxLineWidth + options.paddingRight - 1) >>> 0;
}

async function ffLogoPrintCharsRaw(ff: FF, data: string, printError: boolean): Promise<boolean> {
	const options = ff.instance.config.logo;
	const state = ff.instance.state;
	const buf = new FFstrbuf();
	await ffLogoResolveAutoPosition(ff, options.width + options.paddingLeft + options.paddingRight);
	if (!options.width || !options.height) {
		if (options.position === FFLogoPosition.LEFT) ffStrbufAppendF(buf, '\x1b[2J\x1b[3J\x1b[%u;%uH', options.paddingTop + 1, options.paddingLeft + 1);
		else if (options.position === FFLogoPosition.TOP) { ffStrbufAppendNC(buf, options.paddingTop, '\n'); ffStrbufAppendNC(buf, options.paddingLeft, ' '); }
		else if (options.position === FFLogoPosition.RIGHT) {
			if (!options.width) {
				if (printError) ff.err('Logo (image-raw): Must set logo width when using position right\n');
				return false;
			}
			ffStrbufAppendF(buf, '\x1b[2J\x1b[3J\x1b[%u;9999999H\x1b[%uD', options.paddingTop + 1, options.paddingRight + options.width);
		}
		ffStrbufAppendNS(buf, data.length, data);
		ff.writeFd(1, buf.chars);
		if (options.position === FFLogoPosition.LEFT || options.position === FFLogoPosition.RIGHT) {
			let X = 0, Y = 0;
			const error = await ffGetTerminalResponse(ff, '\x1b[6n', reply => {
				const m = /^[^0-9]*(\d+);(\d+)R/.exec(reply);
				if (!m) return /^[^0-9]*\d+/.test(reply) ? 1 : 0;
				Y = parseInt(m[1], 10) & 0xffff; X = parseInt(m[2], 10) & 0xffff;
				return 2;
			}, 2);
			if (error) {
				if (printError) ff.err(sprintf('\nLogo (image-raw): fail to query cursor position: %s\n', error));
				return true;
			}
			if (options.position === FFLogoPosition.LEFT) {
				if (options.width + options.paddingLeft > X) X = (options.width + options.paddingLeft) & 0xffff;
				state.logoWidth = X + options.paddingRight - 1;
			}
			state.logoHeight = Y;
			ff.out('\x1b[H');
		} else if (options.position === FFLogoPosition.TOP) {
			state.logoWidth = state.logoHeight = 0;
			ffPrintCharTimes(ff, '\n', options.paddingRight);
		}
	} else {
		ffStrbufAppendNC(buf, options.paddingTop, '\n');
		if (options.position === FFLogoPosition.RIGHT) ffStrbufAppendF(buf, '\x1b[9999999C\x1b[%uD', options.paddingRight + options.width);
		else if (options.paddingLeft) ffStrbufAppendF(buf, '\x1b[%uC', options.paddingLeft);
		ffStrbufAppendNS(buf, data.length, data);
		ffStrbufAppendC(buf, '\n');
		if (options.position === FFLogoPosition.LEFT) {
			state.logoWidth = options.width + options.paddingLeft + options.paddingRight;
			state.logoHeight = options.paddingTop + options.height;
			ffStrbufAppendF(buf, '\x1b[%uA', state.logoHeight);
		} else if (options.position === FFLogoPosition.TOP) {
			state.logoWidth = state.logoHeight = 0;
			ffStrbufAppendNC(buf, options.paddingRight, '\n');
		} else if (options.position === FFLogoPosition.RIGHT) {
			state.logoWidth = state.logoHeight = 0;
			ffStrbufAppendF(buf, '\x1b[%uA', options.height);
		}
		ff.writeFd(1, buf.chars);
	}
	return true;
}

export async function ffLogoPrintChars(ff: FF, data: string, doColorReplacement: boolean): Promise<void> {
	const options = ff.instance.config.logo;
	const cache = ff.instance.state.logoLineCache;
	await logoLineCacheBuild(ff, cache, data, doColorReplacement);
	if (options.position !== FFLogoPosition.TOP) return;
	const result = new FFstrbuf();
	for (const line of cache.lines) { ffStrbufAppend(result, line.chars); ffStrbufAppendC(result, '\n'); }
	ffStrbufAppendNC(result, options.paddingBottom, '\n');
	ff.writeFd(1, result.chars);
	ff.instance.state.logoWidth = ff.instance.state.logoHeight = 0;
	logoLineCacheClear(cache);
}

export function ffLogoApplyColors(ff: FF, logo: FFlogo, replacement: boolean): void {
	const display = ff.instance.config.display;
	if (display.colorTitle.length === 0) ffStrbufSetStatic(display.colorTitle, logo.colorTitle ?? logo.colors[0] ?? null);
	if (display.colorKeys.length === 0) ffStrbufSetStatic(display.colorKeys, logo.colorKeys ?? logo.colors[1] ?? null);
	if (replacement) {
		const options = ff.instance.config.logo;
		for (let i = 0; i < logo.colors.length && i < FASTFETCH_LOGO_MAX_COLORS; i++) {
			if (options.colors[i].length === 0) ffStrbufSetStatic(options.colors[i], logo.colors[i]);
		}
	}
}

function logoHasName(logo: FFlogo, name: FFstrbuf, small: boolean): boolean {
	for (const logoName of logo.names) {
		if (small) {
			const len = logoName.length - '_small'.length;
			if (name.length === len && strncasecmp(logoName, name.chars, len) === 0) return true;
		}
		if (ffStrbufIgnCaseEqualS(name, logoName)) return true;
	}
	return false;
}
function logoGetBuiltin(name: FFstrbuf, size: FFLogoSize): FFlogo | null {
	if (name.length === 0 || !isalpha(name.chars[0])) return null;
	for (const logo of ffLogoBuiltins[toupper(name.chars[0]).charCodeAt(0) - 65]) {
		if (size === FFLogoSize.NORMAL && logo.type !== FF_LOGO_LINE_TYPE_NORMAL) continue;
		if (size === FFLogoSize.SMALL && logo.type !== FF_LOGO_LINE_TYPE_SMALL_BIT) continue;
		if (logoHasName(logo, name, size === FFLogoSize.SMALL)) return logo;
	}
	return null;
}
async function logoGetBuiltinDetected(ff: FF, size: FFLogoSize): Promise<FFlogo> {
	const os = await ffDetectOS(ff);
	let logo = logoGetBuiltin(os.id, size);
	if (logo) return logo;
	logo = logoGetBuiltin(os.name, size);
	if (logo) return logo;
	if (ffStrbufContainC(os.idLike, ' ')) {
		const buf = new FFstrbuf();
		for (let start = 0, end = ffStrbufFirstIndexC(os.idLike, ' '); ; start = end + 1, end = ffStrbufNextIndexC(os.idLike, start, ' ')) {
			ffStrbufSetNS(buf, end - start, os.idLike.chars.slice(start));
			logo = logoGetBuiltin(buf, size);
			if (logo) return logo;
			if (end >= os.idLike.length) break;
		}
	} else {
		logo = logoGetBuiltin(os.idLike, size);
		if (logo) return logo;
	}
	logo = logoGetBuiltin(ff.instance.state.platform.sysinfo.name, size);
	if (logo) return logo;
	return ffLogoUnknown;
}
async function logoPrintStruct(ff: FF, logo: FFlogo): Promise<void> {
	ffLogoApplyColors(ff, logo, true);
	await ffLogoPrintChars(ff, logo.lines, true);
}
async function logoPrintNone(ff: FF): Promise<void> {
	if (!ff.instance.config.display.pipe) ffLogoApplyColors(ff, await logoGetBuiltinDetected(ff, FFLogoSize.NORMAL), false);
	ff.instance.state.logoHeight = 0;
	ff.instance.state.logoWidth = 0;
}
async function logoPrintBuiltinIfExists(ff: FF, name: FFstrbuf, size: FFLogoSize): Promise<boolean> {
	const c = name.chars[0];
	if (c === '~' || c === '.' || c === '/') return false;
	if (ffStrbufIgnCaseEqualS(name, 'none')) { await logoPrintNone(ff); return true; }
	const logo = ffLogoGetBuiltinForName(name, size);
	if (logo === null) return false;
	await logoPrintStruct(ff, logo);
	return true;
}
export async function ffLogoPrintDetected(ff: FF, size: FFLogoSize): Promise<void> {
	await logoPrintStruct(ff, await logoGetBuiltinDetected(ff, size));
}
async function logoPrintData(ff: FF, doColorReplacement: boolean, source: FFstrbuf): Promise<boolean> {
	if (source.length === 0) return false;
	ffLogoApplyColors(ff, await logoGetBuiltinDetected(ff, FFLogoSize.NORMAL), doColorReplacement);
	await ffLogoPrintChars(ff, source.chars, doColorReplacement);
	return true;
}
async function updateLogoPath(ff: FF): Promise<boolean> {
	const options = ff.instance.config.logo;
	if (await ffPathExists(ff, options.source.chars, FF_PATHTYPE_FILE)) return true;
	if (ffStrbufEqualS(options.source, '-')) return true;
	if (ffStrbufIgnCaseEqualS(options.source, 'media-cover')) {
		const media = await ffDetectMedia(ff, true);
		if (media.cover.length === 0) return false;
		ffStrbufSet(options.source, media.cover);
		return true;
	}
	const fullPath = new FFstrbuf();
	if (await ffPathExpandEnv(ff, options.source.chars, fullPath) && await ffPathExists(ff, fullPath.chars, FF_PATHTYPE_FILE)) {
		ffStrbufInitMove(options.source, fullPath);
		return true;
	}
	for (const dataDir of ff.instance.state.platform.dataDirs) {
		ffStrbufSet(fullPath, dataDir);
		ffStrbufAppendS(fullPath, 'fastfetch/logos/');
		ffStrbufAppend(fullPath, options.source);
		if (await ffPathExists(ff, fullPath.chars, FF_PATHTYPE_FILE)) {
			ffStrbufInitMove(options.source, fullPath);
			return true;
		}
	}
	return false;
}
async function logoPrintFileIfExists(ff: FF, doColorReplacement: boolean, raw: boolean): Promise<boolean> {
	const options = ff.instance.config.logo;
	const content = new FFstrbuf();
	const ok = ffStrbufEqualS(options.source, '-') ? await ffAppendStdinBuffer(ff, content) : await ffAppendFileBuffer(ff, options.source.chars, content);
	if (!ok) {
		if (ff.instance.config.display.showErrors) ff.err(sprintf('Logo: Failed to load file content from logo source: %s\n', options.source.chars));
		return false;
	}
	ffLogoApplyColors(ff, await logoGetBuiltinDetected(ff, FFLogoSize.NORMAL), doColorReplacement);
	if (raw) return await ffLogoPrintCharsRaw(ff, content.chars, ff.instance.config.display.showErrors);
	await ffLogoPrintChars(ff, content.chars, doColorReplacement);
	return true;
}
async function logoPrintImageIfExists(ff: FF, logo: FFLogoType, printError: boolean): Promise<boolean> {
	if (!await ffLogoPrintImageIfExists(ff, logo, printError)) return false;
	ffLogoApplyColors(ff, await logoGetBuiltinDetected(ff, FFLogoSize.NORMAL), false);
	return true;
}
async function logoTryKnownType(ff: FF): Promise<boolean> {
	const options = ff.instance.config.logo;
	const showErrors = ff.instance.config.display.showErrors;
	if (options.type === FFLogoType.NONE) { await logoPrintNone(ff); return true; }
	if (options.type === FFLogoType.BUILTIN) return await logoPrintBuiltinIfExists(ff, options.source, FFLogoSize.UNKNOWN);
	if (options.type === FFLogoType.SMALL) return await logoPrintBuiltinIfExists(ff, options.source, FFLogoSize.SMALL);
	if (options.type === FFLogoType.DATA) return await logoPrintData(ff, true, options.source);
	if (options.type === FFLogoType.DATA_RAW) return await logoPrintData(ff, false, options.source);
	if (options.type === FFLogoType.COMMAND_RAW) {
		const source = new FFstrbuf();
		const error = await ffProcessAppendStdOut(ff, source, ['/bin/sh', '-c', options.source.chars]);
		if (error) {
			if (showErrors) ff.err(sprintf('Logo: failed to execute command `%s`: %s\n', options.source.chars, error));
			return false;
		}
		return await logoPrintData(ff, false, source);
	}
	if (!await updateLogoPath(ff)) {
		if (showErrors) ff.err(sprintf('Logo: Failed to resolve logo source: %s\n', options.source.chars));
		return false;
	}
	if (options.type === FFLogoType.FILE) return await logoPrintFileIfExists(ff, true, false);
	if (options.type === FFLogoType.FILE_RAW) return await logoPrintFileIfExists(ff, false, false);
	if (options.type === FFLogoType.IMAGE_RAW) return await logoPrintFileIfExists(ff, false, true);
	return await logoPrintImageIfExists(ff, options.type, showErrors);
}

export async function ffLogoPrint(ff: FF): Promise<void> {
	const options = ff.instance.config.logo;
	const showErrors = ff.instance.config.display.showErrors;
	if (options.type === FFLogoType.NONE) { await logoPrintNone(ff); return; }
	if (options.type === FFLogoType.SPIN) { await ffSpinLogoPrint(ff); return; }
	if (options.source.length === 0) {
		await ffLogoPrintDetected(ff, options.type === FFLogoType.SMALL ? FFLogoSize.SMALL : FFLogoSize.NORMAL);
		return;
	}
	if (options.source.length > 0 && options.type !== FFLogoType.AUTO) {
		if (!await logoTryKnownType(ff)) {
			if (showErrors && (options.type === FFLogoType.BUILTIN || options.type === FFLogoType.SMALL))
				ff.err(sprintf('Logo: Failed to load %s logo: %s\n', options.type === FFLogoType.BUILTIN ? 'builtin' : 'builtin small', options.source.chars));
			await ffLogoPrintDetected(ff, FFLogoSize.UNKNOWN);
		}
		return;
	}
	if (await logoPrintBuiltinIfExists(ff, options.source, FFLogoSize.UNKNOWN)) return;
	if (await updateLogoPath(ff)) {
		if (ffStrbufEndsWithIgnCaseS(options.source, '.raw')) {
			if (await logoPrintFileIfExists(ff, false, true)) return;
		}
		if (!ffStrbufEndsWithIgnCaseS(options.source, '.txt')) {
			const terminal = await ffDetectTerminal(ff);
			const supportsIterm2 = ffStrbufEqualS(terminal.prettyName, 'iTerm');
			if (supportsIterm2 && await logoPrintImageIfExists(ff, FFLogoType.IMAGE_ITERM, false)) return;
			const supportsKitty = ['kitty', 'konsole', 'wezterm', 'wayst', 'ghostty', 'warp'].some(n => ffStrbufIgnCaseEqualS(terminal.processName, n));
			if (await logoPrintImageIfExists(ff, supportsKitty ? FFLogoType.IMAGE_KITTY : FFLogoType.IMAGE_CHAFA, false)) return;
		}
		if (await logoPrintFileIfExists(ff, true, false)) return;
	} else if (showErrors) ff.err(sprintf('Logo: Failed to resolve logo source: %s\n', options.source.chars));
	await ffLogoPrintDetected(ff, FFLogoSize.UNKNOWN);
}

export function ffLogoPrintLine(ff: FF): void {
	const cache = ff.instance.state.logoLineCache;
	const logo = ff.instance.config.logo;
	const state = ff.instance.state;
	if (cache.lines.length > 0) {
		if (cache.nextLine < cache.lines.length) {
			const line = cache.lines[cache.nextLine];
			if (logo.position === FFLogoPosition.RIGHT) {
				ff.out(sprintf('\x1b[9999999C\x1b[%uD', cache.rightOffset));
				ff.out(line.chars.chars);
				ff.out('\x1b[G');
			} else {
				ff.out(line.chars.chars);
				let remaining = state.logoWidth;
				remaining = line.width < remaining ? remaining - line.width : 0;
				ffPrintCharTimes(ff, ' ', remaining);
			}
			++cache.nextLine;
		} else if (logo.position === FFLogoPosition.LEFT) ffPrintCharTimes(ff, ' ', state.logoWidth);
	} else if (state.logoWidth > 0) ff.out(sprintf('\x1b[%uC', state.logoWidth));
	if (state.dynamicInterval > 0 && logo.position === FFLogoPosition.LEFT) ff.out('\x1b[K');
	++state.keysHeight;
}

export function ffLogoPrintRemaining(ff: FF): void {
	const cache = ff.instance.state.logoLineCache;
	const logo = ff.instance.config.logo;
	const state = ff.instance.state;
	if (cache.lines.length > 0 && (logo.position === FFLogoPosition.LEFT || logo.position === FFLogoPosition.RIGHT)) {
		while (cache.nextLine < cache.lines.length) {
			const line = cache.lines[cache.nextLine];
			if (logo.position === FFLogoPosition.RIGHT) ff.out(sprintf('\x1b[9999999C\x1b[%uD', cache.rightOffset));
			ffStrbufPutTo(ff, line.chars);
			++cache.nextLine;
		}
		if (!ff.instance.config.display.pipe) ff.out(FASTFETCH_TEXT_MODIFIER_RESET);
		state.keysHeight = state.logoHeight + 1;
		logoLineCacheClear(cache);
		return;
	}
	if (state.keysHeight <= state.logoHeight) ffPrintCharTimes(ff, '\n', state.logoHeight - state.keysHeight + 1);
	state.keysHeight = state.logoHeight + 1;
}

export async function ffLogoBuiltinPrint(ff: FF): Promise<void> {
	const options = ff.instance.config.logo;
	options.position = FFLogoPosition.TOP;
	options.paddingRight = 2;
	const buf = new FFstrbuf();
	for (let ch = 0; ch < 26; ++ch) {
		for (const logo of ffLogoBuiltins[ch]) {
			if (ff.instance.config.display.pipe) ffStrbufSetF(buf, '%s:\n', logo.names[0]);
			else ffStrbufSetF(buf, '\x1b[%sm%s:\x1b[0m\n', logo.colors[0], logo.names[0]);
			ff.writeFd(1, buf.chars);
			await logoPrintStruct(ff, logo);
			for (let i = 0; i < FASTFETCH_LOGO_MAX_COLORS; i++) ffStrbufClear(options.colors[i]);
		}
	}
}
export function ffLogoBuiltinList(ff: FF): void {
	let counter = 0;
	for (let ch = 0; ch < 26; ++ch) {
		for (const logo of ffLogoBuiltins[ch]) {
			++counter;
			ff.out(sprintf('%u)%s ', counter, counter < 10 ? ' ' : ''));
			for (const name of logo.names) ff.out(sprintf('"%s" ', name));
			ff.putchar('\n');
		}
	}
}
export function ffLogoBuiltinListAutocompletion(ff: FF): void {
	for (let ch = 0; ch < 26; ++ch) for (const logo of ffLogoBuiltins[ch]) ff.out(sprintf('%s\n', logo.names[0]));
}
export function ffLogoGetBuiltinForName(name: FFstrbuf, size: FFLogoSize): FFlogo | null {
	return ffStrbufEqualS(name, '?') ? ffLogoUnknown : logoGetBuiltin(name, size);
}
export const ffLogoGetBuiltinDetected = logoGetBuiltinDetected;
