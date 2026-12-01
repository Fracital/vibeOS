// fastfetch 2.71.0 src/common/option.h and src/common/impl/option.c.
// unsigned long and long are 32 bits on wasm32: strtoul and strtol saturate
// there, so the `num > UINT32_MAX` checks of option.c never fire.
import type { FF } from './ff';
import { FFstrbuf, ffStrbufAppendS, ffStrbufAppend, ffStrbufAppendUInt, ffStrbufAppendF, ffStrbufTrimRight, ffStrbufClear } from './FFstrbuf';
import { cstr, sprintf, strcasecmp, strncasecmp, strtoul, strtol } from './libc';
import { ffCharIsEnglishAlphabet, ffStrEqualsIgnCase, ffStrStartsWithIgnCase, ffStrSet } from './strutil';
import * as C from './color';

export interface FFModuleFormatArg { desc: string; name: string }
export interface FFModuleArgs {
	key: FFstrbuf;
	keyColor: FFstrbuf;
	keyIcon: FFstrbuf;
	outputFormat: FFstrbuf;
	outputColor: FFstrbuf;
	keyWidth: number;
}
export type FFKeyValuePair = [string, number];

// the start of the inner key if ARGUMENTKEY is --MODULENAME or --MODULENAME-..., null otherwise
export function ffOptionTestPrefix(argumentKey: string, moduleName: string): string | null {
	if (!(argumentKey[0] === '-' && argumentKey[1] === '-')) return null;
	let sub = argumentKey.slice(2);
	if (strncasecmp(sub, moduleName, moduleName.length) !== 0) return null;
	sub = sub.slice(moduleName.length);
	if (sub === '') return sub;
	if (sub[0] !== '-') return null;
	return sub.slice(1);
}
export function ffOptionParseString(ff: FF, argumentKey: string, value: string | null, buffer: FFstrbuf): void {
	if (value === null) {
		ff.err(sprintf('Error: usage: %s <str>\n', argumentKey));
		ff.exit(477);
	}
	buffer.chars = cstr(value);
}
export function ffOptionParseUInt32(ff: FF, argumentKey: string, value: string | null): number {
	if (value === null) {
		ff.err(sprintf('Error: usage: %s <num>\n', argumentKey));
		ff.exit(480);
	}
	const v = cstr(value);
	const [num, end] = strtoul(v, 0, 10);
	if (v[0] === '-' || end !== v.length) {
		ff.err(sprintf('Error: usage: %s <num>\n', argumentKey));
		ff.exit(479);
	}
	return num;
}
export function ffOptionParseInt32(ff: FF, argumentKey: string, value: string | null): number {
	if (value === null) {
		ff.err(sprintf('Error: usage: %s <num>\n', argumentKey));
		ff.exit(480);
	}
	const v = cstr(value);
	const [num, end] = strtol(v, 0, 10);
	if (end !== v.length) {
		ff.err(sprintf('Error: usage: %s <num>\n', argumentKey));
		ff.exit(479);
	}
	return num;
}
export function ffOptionParseEnum(ff: FF, argumentKey: string, requestedKey: string | null, pairs: readonly FFKeyValuePair[]): number {
	if (requestedKey === null) {
		ff.err(sprintf('Error: usage: %s <value>\n', argumentKey));
		ff.exit(476);
	}
	for (const [key, value] of pairs) if (strcasecmp(requestedKey, key) === 0) return value;
	ff.err(sprintf('Error: unknown %s value: %s\n', argumentKey, requestedKey));
	ff.exit(478);
}
export function ffOptionParseBoolean(str: string | null | undefined): boolean {
	return !ffStrSet(str) || ffStrEqualsIgnCase(str!, 'true') || ffStrEqualsIgnCase(str!, 'yes') || ffStrEqualsIgnCase(str!, 'on') || ffStrEqualsIgnCase(str!, '1');
}

export function ffOptionParseColorNoClear(ff: FF, value: string | null | undefined, buffer: FFstrbuf): void {
	if (!value) return;
	value = cstr(value);
	if (value === '') return;
	if (value[0] === '\x1b' && value[1] === '[') {
		ffStrbufAppendS(buffer, value.slice(2));
		ffStrbufTrimRight(buffer, 'm');
		return;
	}
	const display = ff.instance.config.display;
	const codes: [string, string][] = [
		['reset_', C.FF_COLOR_MODE_RESET], ['bold_', C.FF_COLOR_MODE_BOLD], ['bright_', C.FF_COLOR_MODE_BOLD], ['dim_', C.FF_COLOR_MODE_DIM],
		['italic_', C.FF_COLOR_MODE_ITALIC], ['underline_', C.FF_COLOR_MODE_UNDERLINE], ['blink_', C.FF_COLOR_MODE_BLINK], ['inverse_', C.FF_COLOR_MODE_INVERSE],
		['hidden_', C.FF_COLOR_MODE_HIDDEN], ['strike_', C.FF_COLOR_MODE_STRIKETHROUGH], ['black', C.FF_COLOR_FG_BLACK], ['red', C.FF_COLOR_FG_RED],
		['green', C.FF_COLOR_FG_GREEN], ['yellow', C.FF_COLOR_FG_YELLOW], ['blue', C.FF_COLOR_FG_BLUE], ['magenta', C.FF_COLOR_FG_MAGENTA],
		['cyan', C.FF_COLOR_FG_CYAN], ['white', C.FF_COLOR_FG_WHITE], ['default', C.FF_COLOR_FG_DEFAULT], ['light_black', C.FF_COLOR_FG_LIGHT_BLACK],
		['light_red', C.FF_COLOR_FG_LIGHT_RED], ['light_green', C.FF_COLOR_FG_LIGHT_GREEN], ['light_yellow', C.FF_COLOR_FG_LIGHT_YELLOW],
		['light_blue', C.FF_COLOR_FG_LIGHT_BLUE], ['light_magenta', C.FF_COLOR_FG_LIGHT_MAGENTA], ['light_cyan', C.FF_COLOR_FG_LIGHT_CYAN],
		['light_white', C.FF_COLOR_FG_LIGHT_WHITE],
	];
	const props: [string, FFstrbuf, boolean][] = [
		['keys', display.colorKeys, true], ['title', display.colorTitle, true], ['output', display.colorOutput, false], ['separator', display.colorSeparator, false],
	];
	let i = 0;
	next: while (i < value.length) {
		const rest = value.slice(i);
		if (ffCharIsEnglishAlphabet(value[i])) {
			for (const [prefix, code] of codes) {
				if (ffStrStartsWithIgnCase(rest, prefix)) { ffStrbufAppendS(buffer, code); i += prefix.length; continue next; }
			}
			for (const [prefix, prop, honorBright] of props) {
				if (ffStrStartsWithIgnCase(rest, prefix)) {
					if (honorBright && display.brightColor) ffStrbufAppendS(buffer, '1;');
					if (prop.length) ffStrbufAppend(buffer, prop);
					else ffStrbufAppendS(buffer, C.FF_COLOR_FG_DEFAULT);
					i += prefix.length;
					continue next;
				}
			}
			ff.err(sprintf('Error: invalid color code found: %s\n', rest));
			ff.exit(479);
		} else if (value[i] === '@') {
			i++;
			const [color, end] = strtoul(value, i, 10);
			if (end === i || color > 255) {
				ff.err(sprintf('Error: invalid 256 color code found: %s\n', value.slice(i)));
				ff.exit(479);
			}
			ffStrbufAppendS(buffer, C.FF_COLOR_FG_256);
			ffStrbufAppendUInt(buffer, color);
			i = end;
			continue;
		} else if (value[i] === '#') {
			i++;
			let [rgb, end] = strtoul(value, i, 16);
			if (end === i) {
				ff.err(sprintf('Error: invalid RGB color code found: %s\n', value.slice(i)));
				ff.exit(479);
			}
			if (end - i > 6) {
				ff.err(sprintf('Error: RGB color code too long: %s\n', value.slice(i)));
				ff.exit(479);
			} else if (end - i === 3) {
				rgb = ((rgb & 0xf00) >> 8) * 0x110000 + ((rgb & 0x0f0) >> 4) * 0x001100 + (rgb & 0x00f) * 0x000011;
			} else if (end - i !== 6) {
				ff.err(sprintf('Error: invalid RGB color code length: %s\n', value.slice(i)));
				ff.exit(479);
			}
			ffStrbufAppendF(buffer, C.FF_COLOR_FG_RGB + '%u;%u;%u', rgb >>> 16, (rgb >>> 8) & 0xff, rgb & 0xff);
			i = end;
			continue;
		}
		buffer.chars += value[i];
		i++;
	}
}
export function ffOptionParseColor(ff: FF, value: string | null | undefined, buffer: FFstrbuf): void {
	ffStrbufClear(buffer);
	ffOptionParseColorNoClear(ff, value, buffer);
}
export function ffOptionInitModuleArg(icon: string | null): FFModuleArgs {
	return { key: new FFstrbuf(), keyColor: new FFstrbuf(), keyIcon: new FFstrbuf(icon ?? ''), outputFormat: new FFstrbuf(), outputColor: new FFstrbuf(), keyWidth: 0 };
}
export const ffOptionDestroyModuleArg = (_args: FFModuleArgs): void => {};
