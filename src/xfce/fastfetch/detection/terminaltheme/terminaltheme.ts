// fastfetch 2.71.0 src/detection/terminaltheme/terminaltheme.h and terminaltheme.c.
import type { FF } from '../../common/ff';
import { ffGetTerminalResponse } from '../../common/impl/io_unix';
import { ffStrSet } from '../../common/strutil';

export interface FFTerminalThemeColor { r: number; g: number; b: number; dark: boolean }
export interface FFTerminalThemeResult { fg: FFTerminalThemeColor; bg: FFTerminalThemeColor }

// "%*[^0-9]10;rgb:%hx/%hx/%hx%*[^0-9]11;rgb:%hx/%hx/%hx" (vsscanf): fields matched
function scanColors(s: string, out: number[]): number {
	let i = 0;
	const skipNonDigits = (): boolean => { const st = i; while (i < s.length && !(s[i] >= '0' && s[i] <= '9')) i++; return i > st; };
	const lit = (t: string): boolean => { if (s.startsWith(t, i)) { i += t.length; return true; } return false; };
	const hex = (): number | null => {
		const m = /^\s*([0-9a-fA-F]+)/.exec(s.slice(i));
		if (!m) return null;
		i += m[0].length;
		return parseInt(m[1], 16) & 0xffff;
	};
	let n = 0;
	if (!skipNonDigits() || !lit('10;rgb:')) return n || -1;
	for (let k = 0; k < 3; k++) { if (k && !lit('/')) return n; const v = hex(); if (v === null) return n; out[n++] = v; }
	if (!skipNonDigits() || !lit('11;rgb:')) return n;
	for (let k = 0; k < 3; k++) { if (k && !lit('/')) return n; const v = hex(); if (v === null) return n; out[n++] = v; }
	return n;
}

async function detectByEscapeCode(ff: FF, result: FFTerminalThemeResult): Promise<boolean> {
	const v: number[] = [];
	const error = await ffGetTerminalResponse(ff, '\x1b]10;?\x1b\\\x1b]11;?\x1b\\', reply => scanColors(reply, v), 6);
	if (error !== null) return false;
	[result.fg.r, result.fg.g, result.fg.b, result.bg.r, result.bg.g, result.bg.b] = v;
	if (result.fg.r > 0x0100 || result.fg.g > 0x0100 || result.fg.b > 0x0100) { result.fg.r = Math.floor(result.fg.r / 0x100); result.fg.g = Math.floor(result.fg.g / 0x100); result.fg.b = Math.floor(result.fg.b / 0x100); }
	if (result.bg.r > 0x0100 || result.bg.g > 0x0100 || result.bg.b > 0x0100) { result.bg.r = Math.floor(result.bg.r / 0x100); result.bg.g = Math.floor(result.bg.g / 0x100); result.bg.b = Math.floor(result.bg.b / 0x100); }
	return true;
}

const FGBG: [number, number, number][] = [
	[0, 0, 0], [205, 0, 0], [0, 205, 0], [205, 205, 0], [0, 0, 238], [205, 0, 205], [0, 205, 205], [229, 229, 229],
	[127, 127, 127], [255, 0, 0], [0, 255, 0], [255, 255, 0], [92, 92, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
];
function fgbgToColor(num: number): FFTerminalThemeColor {
	const [r, g, b] = FGBG[num] ?? [0, 0, 0];
	return { r, g, b, dark: false };
}
function detectByEnv(ff: FF, result: FFTerminalThemeResult): boolean {
	const color = ff.guest.env.COLORFGBG;
	if (!ffStrSet(color)) return false;
	const m = /^\s*([+-]?\d+);\s*([+-]?\d+)/.exec(color!);
	if (!m) return false;
	result.fg = fgbgToColor(parseInt(m[1], 10));
	result.bg = fgbgToColor(parseInt(m[2], 10));
	return true;
}

export async function ffDetectTerminalTheme(ff: FF, forceEnv: boolean): Promise<FFTerminalThemeResult | null> {
	const result: FFTerminalThemeResult = { fg: { r: 0, g: 0, b: 0, dark: false }, bg: { r: 0, g: 0, b: 0, dark: false } };
	if (!((!forceEnv && await detectByEscapeCode(ff, result)) || detectByEnv(ff, result))) return null;
	result.fg.dark = result.fg.r * 299 + result.fg.g * 587 + result.fg.b * 114 < 128000;
	result.bg.dark = result.bg.r * 299 + result.bg.g * 587 + result.bg.b * 114 < 128000;
	return result;
}
