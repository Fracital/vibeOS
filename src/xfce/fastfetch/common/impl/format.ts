// fastfetch 2.71.0 src/common/format.h, argType.h and src/common/impl/format.c.
// Excluded: parseLuaString and appendLuaError (FF_HAVE_LUA: the wasm build has
// ENABLE_LUA=OFF, so a "lua:" format is an ordinary format string there too).
// FF_ARG's C type comes from _Generic; here each argument names its type.
import type { FF } from '../ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendDouble, ffStrbufAppendF, ffStrbufAppendNC, ffStrbufAppendNS, ffStrbufAppendS, ffStrbufAppendSInt, ffStrbufAppendUInt, ffStrbufClear, ffStrbufNextIndexC, ffStrbufSubstrAfter, ffStrbufSubstrBefore, ffStrbufTrimRightSpace } from '../FFstrbuf';
import { FASTFETCH_TEXT_MODIFIER_RESET } from '../color';
import { FFFractionTrailingZerosType } from '../instance';
import { ffCharIsEnglishAlphabet, ffStrEqualsIgnCase, ffStrSet } from '../strutil';
import { ffOptionParseColorNoClear } from '../option';
import { strtoll, strtoul, cstr } from '../libc';

export type FFArgType = 'null' | 'uint' | 'uint64' | 'uint16' | 'uint8' | 'int' | 'string' | 'strbuf' | 'float' | 'double' | 'list' | 'bool' | 'buffer';
export interface FFformatarg {
	type: FFArgType;
	// number (uint/int/float/double, uint64 may be bigint), string | null, FFstrbuf, FFstrbuf[], boolean, { length }
	value: unknown;
	name: string | null;
}
// FF_ARG by type
export const FF_ARG = {
	uint: (v: number, name: string | null): FFformatarg => ({ type: 'uint', value: v >>> 0, name }),
	uint64: (v: number | bigint, name: string | null): FFformatarg => ({ type: 'uint64', value: BigInt.asUintN(64, BigInt(typeof v === 'number' ? Math.trunc(v) : v)), name }),
	uint16: (v: number, name: string | null): FFformatarg => ({ type: 'uint16', value: v & 0xffff, name }),
	uint8: (v: number, name: string | null): FFformatarg => ({ type: 'uint8', value: v & 0xff, name }),
	int: (v: number, name: string | null): FFformatarg => ({ type: 'int', value: v | 0, name }),
	str: (v: string | null, name: string | null): FFformatarg => ({ type: 'string', value: v, name }),
	sb: (v: FFstrbuf, name: string | null): FFformatarg => ({ type: 'strbuf', value: v, name }),
	float: (v: number, name: string | null): FFformatarg => ({ type: 'float', value: Math.fround(v), name }),
	double: (v: number, name: string | null): FFformatarg => ({ type: 'double', value: v, name }),
	list: (v: FFstrbuf[], name: string | null): FFformatarg => ({ type: 'list', value: v, name }),
	bool: (v: boolean, name: string | null): FFformatarg => ({ type: 'bool', value: v, name }),
	buffer: (length: number, name: string | null): FFformatarg => ({ type: 'buffer', value: { length }, name }),
	null: (name: string | null): FFformatarg => ({ type: 'null', value: null, name }),
};

export function ffFormatAppendFormatArg(ff: FF, buffer: FFstrbuf, arg: FFformatarg): void {
	const display = ff.instance.config.display;
	switch (arg.type) {
		case 'int': ffStrbufAppendSInt(buffer, arg.value as number); break;
		case 'uint': case 'uint64': case 'uint16': case 'uint8': ffStrbufAppendUInt(buffer, arg.value as number | bigint); break;
		case 'string': ffStrbufAppendS(buffer, arg.value as string | null); break;
		case 'strbuf': ffStrbufAppend(buffer, arg.value as FFstrbuf); break;
		case 'float': case 'double':
			ffStrbufAppendDouble(buffer, arg.value as number, display.fractionNdigits, display.fractionTrailingZeros !== FFFractionTrailingZerosType.NEVER);
			break;
		case 'bool': ffStrbufAppendS(buffer, arg.value ? 'true' : 'false'); break;
		case 'list': {
			const list = arg.value as FFstrbuf[];
			for (let i = 0; i < list.length; i++) {
				ffStrbufAppend(buffer, list[i]);
				if (i < list.length - 1) ffStrbufAppendS(buffer, ', ');
			}
			break;
		}
		case 'buffer': ffStrbufAppendF(buffer, 'buffer(%u bytes)', (arg.value as { length: number }).length); break;
		default: break;
	}
}

// strtol() to int32_t, clamped
function strToInt32(s: string, start: number): [number, number] {
	const [v, end] = strtoll(s, start, 10);
	return [v > 0x7fffffffn ? 0x7fffffff : v < -0x80000000n ? -0x80000000 : Number(v), end];
}

function getArgumentIndex(placeholderValue: string, args: readonly FFformatarg[]): number {
	const first = placeholderValue[0];
	if (first === undefined || first === '') return 0;
	if (first >= '0' && first <= '9') {
		const [result, end] = strtoul(placeholderValue, 0, 10);
		if (result > args.length) return 0xffffffff;
		if (end !== placeholderValue.length) return 0xffffffff;
		return result;
	}
	if (ffCharIsEnglishAlphabet(first)) {
		for (let i = 0; i < args.length; ++i) if (args[i].name && ffStrEqualsIgnCase(placeholderValue, args[i].name!)) return i + 1;
	}
	return 0xffffffff;
}

function appendInvalidPlaceholder(buffer: FFstrbuf, start: string, placeholderValue: string, index: number, formatStringLength: number): void {
	ffStrbufAppendS(buffer, start);
	ffStrbufAppendS(buffer, placeholderValue);
	if (index < formatStringLength) ffStrbufAppendC(buffer, '}');
}

function formatArgSet(arg: FFformatarg): boolean {
	const v = arg.value;
	if (v === null || v === undefined) return false;
	switch (arg.type) {
		case 'double': case 'float': return (v as number) > 0.0;
		case 'int': return (v as number) > 0;
		case 'strbuf': return (v as FFstrbuf).length > 0;
		case 'string': return ffStrSet(v as string);
		case 'uint8': case 'uint16': case 'uint': return (v as number) > 0;
		case 'uint64': return BigInt(v as bigint) > 0n;
		case 'bool': return v as boolean;
		case 'list': return (v as FFstrbuf[]).length > 0;
		default: return false;
	}
}

// length of the CSI sequence at I, 0 if none
function ansiEscapeLength(s: string, i: number): number {
	if (s[i] !== '\x1b' || s[i + 1] !== '[') return 0;
	let p = i + 2;
	while (p < s.length && s[p] >= '0' && s[p] <= '?') ++p;
	while (p < s.length && s[p] >= ' ' && s[p] <= '/') ++p;
	if (p >= s.length || s[p] < '@' || s[p] > '~') return 0;
	return p - i + 1;
}
function skipAnsiEscape(inp: FFstrbuf, out: FFstrbuf, trailingEscape: FFstrbuf | null): boolean {
	let prefixLen = 0;
	while (inp.length - prefixLen >= 2) {
		const len = ansiEscapeLength(inp.chars, prefixLen);
		if (len === 0) break;
		prefixLen += len;
	}
	if (prefixLen === 0) return false;
	ffStrbufAppendNS(out, prefixLen, inp.chars);
	ffStrbufSubstrAfter(inp, prefixLen - 1);
	if (trailingEscape) {
		let end = inp.length;
		while (end >= 3) {
			let start = end - 1;
			while (start > 0 && inp.chars[start] !== '\x1b') --start;
			const len = ansiEscapeLength(inp.chars, start);
			if (len === 0 || start + len !== end) break;
			end = start;
		}
		if (end < inp.length) {
			trailingEscape.chars = inp.chars.slice(end);
			ffStrbufSubstrBefore(inp, end);
		}
	}
	return true;
}

function findConditionalEnd(formatstr: FFstrbuf, i: number, marker: string, args: readonly FFformatarg[]): number {
	const s = formatstr.chars;
	let depth = 0;
	for (++i; i < s.length; ++i) {
		if (s[i] !== '{') continue;
		++i;
		if (i >= s.length) break;
		if (s[i] === '{') continue;
		const iEnd = ffStrbufNextIndexC(formatstr, i, '}');
		if (s[i] === marker) {
			if (iEnd - i === 1) {
				if (depth === 0) return iEnd;
				--depth;
			} else {
				const placeholderValue = cstr(s.slice(i + 1, iEnd));
				const index = getArgumentIndex(placeholderValue, args);
				if (index >= 1 && index <= args.length) ++depth;
			}
		}
		i = iEnd;
	}
	return s.length;
}

function parseFormatString(ff: FF, buffer: FFstrbuf, formatstr: FFstrbuf, args: readonly FFformatarg[]): boolean {
	const display = ff.instance.config.display;
	const s = formatstr.chars;
	const numArgs = args.length;
	let argCounter = 0, numOpenIfs = 0, numOpenNotIfs = 0;
	for (let i = 0; i < s.length; ++i) {
		if (s[i] !== '{') { ffStrbufAppendC(buffer, s[i]); continue; }
		++i;
		if (i >= s.length) { ffStrbufAppendC(buffer, '{'); break; }
		if (s[i] === '{') { ffStrbufAppendC(buffer, '{'); continue; }
		let placeholderValue: string;
		{
			const iEnd = ffStrbufNextIndexC(formatstr, i, '}');
			placeholderValue = s.slice(i, iEnd);
			i = iEnd;
		}
		// C reads the placeholder as a C string
		placeholderValue = cstr(placeholderValue);
		const firstChar = placeholderValue[0] ?? '';
		if (placeholderValue.length === 1) {
			if (firstChar === '-') break;
			if (firstChar === '?') {
				if (numOpenIfs === 0) appendInvalidPlaceholder(buffer, '{', placeholderValue, i, s.length);
				else --numOpenIfs;
				continue;
			}
			if (firstChar === '/') {
				if (numOpenNotIfs === 0) appendInvalidPlaceholder(buffer, '{', placeholderValue, i, s.length);
				else --numOpenNotIfs;
				continue;
			}
			if (firstChar === '#') {
				if (!display.pipe) ffStrbufAppendS(buffer, FASTFETCH_TEXT_MODIFIER_RESET);
				continue;
			}
		}
		if (firstChar === '?') {
			placeholderValue = placeholderValue.slice(1);
			const index = getArgumentIndex(placeholderValue, args);
			if (index > numArgs || index < 1) { appendInvalidPlaceholder(buffer, '{?', placeholderValue, i, s.length); continue; }
			if (formatArgSet(args[index - 1])) { ++numOpenIfs; continue; }
			i = findConditionalEnd(formatstr, i, '?', args);
			continue;
		}
		if (firstChar === '/') {
			placeholderValue = placeholderValue.slice(1);
			const index = getArgumentIndex(placeholderValue, args);
			if (index > numArgs || index < 1) { appendInvalidPlaceholder(buffer, '{/', placeholderValue, i, s.length); continue; }
			if (!formatArgSet(args[index - 1])) { ++numOpenNotIfs; continue; }
			i = findConditionalEnd(formatstr, i, '/', args);
			continue;
		}
		if (firstChar === '#') {
			if (!display.pipe) {
				ffStrbufAppendS(buffer, '\x1b[');
				ffOptionParseColorNoClear(ff, placeholderValue.slice(1), buffer);
				ffStrbufAppendC(buffer, 'm');
			}
			continue;
		}
		if (firstChar === '$') {
			const [indexSigned, pend] = strToInt32(placeholderValue, 1);
			if (pend === 1) {
				const envValue = ff.guest.env[placeholderValue.slice(1)];
				if (envValue !== undefined) ffStrbufAppendS(buffer, envValue);
				else appendInvalidPlaceholder(buffer, '{', placeholderValue, i, s.length);
			} else {
				const constants = display.constants;
				const index = (indexSigned < 0 ? constants.length + indexSigned : indexSigned - 1) >>> 0;
				if (pend !== placeholderValue.length || constants.length <= index) appendInvalidPlaceholder(buffer, '{', placeholderValue, i, s.length);
				else ffStrbufAppend(buffer, constants[index]);
			}
			continue;
		}
		let sepPos = -1;
		for (let p = 0; p < placeholderValue.length; p++) {
			const c = placeholderValue[p];
			if (c === ':' || c === '<' || c === '>' || c === '|' || c === '~') { sepPos = p; break; }
		}
		const cSep = sepPos >= 0 ? placeholderValue[sepPos] : '';
		const name = sepPos >= 0 ? placeholderValue.slice(0, sepPos) : placeholderValue;
		const rest = sepPos >= 0 ? placeholderValue.slice(sepPos + 1) : '';
		let index = getArgumentIndex(name, args);
		if (index === 0) index = ++argCounter;
		if (index > numArgs) { appendInvalidPlaceholder(buffer, '{', placeholderValue, i, s.length); continue; }
		if (!cSep) {
			ffFormatAppendFormatArg(ff, buffer, args[index - 1]);
		} else if (cSep === '~') {
			const tempString = new FFstrbuf();
			ffFormatAppendFormatArg(ff, tempString, args[index - 1]);
			const trailingEscape = new FFstrbuf();
			skipAnsiEscape(tempString, buffer, trailingEscape);
			let [start, pEnd] = strToInt32(rest, 0);
			const hasEnd = rest[pEnd] === ',';
			let end = 0;
			if (hasEnd) [end, pEnd] = strToInt32(rest, pEnd + 1);
			const valid = pEnd === rest.length;
			if (valid) {
				if (start < 0) start = tempString.length + start;
				if (start >= 0 && start < tempString.length) {
					if (!hasEnd) ffStrbufAppendNS(buffer, tempString.length - start, tempString.chars.slice(start));
					else {
						if (end < 0) end = tempString.length + end;
						if (end >= 0 && end > tempString.length) end = tempString.length;
						if (end > start) ffStrbufAppendNS(buffer, end - start, tempString.chars.slice(start));
					}
				}
			}
			if (trailingEscape.length > 0) ffStrbufAppend(buffer, trailingEscape);
			if (!valid) { appendInvalidPlaceholder(buffer, '{', placeholderValue, i, s.length); continue; }
		} else {
			let [truncLength, pEnd] = strToInt32(rest, 0);
			if (pEnd !== rest.length) { appendInvalidPlaceholder(buffer, '{', placeholderValue, i, s.length); continue; }
			let ellipsis = false;
			if (truncLength < 0) {
				ellipsis = true;
				truncLength = truncLength === -0x80000000 ? 0x7fffffff : -truncLength;
			}
			const tempString = new FFstrbuf();
			ffFormatAppendFormatArg(ff, tempString, args[index - 1]);
			const trailingEscape = new FFstrbuf();
			skipAnsiEscape(tempString, buffer, trailingEscape);
			const tl = truncLength >>> 0;
			if (tempString.length === tl) ffStrbufAppend(buffer, tempString);
			else if (tempString.length > tl) {
				if (cSep === ':') {
					ffStrbufSubstrBefore(tempString, tl);
					ffStrbufTrimRightSpace(tempString);
				} else ffStrbufSubstrBefore(tempString, !ellipsis ? tl : tl - 1);
				ffStrbufAppend(buffer, tempString);
				if (ellipsis) ffStrbufAppendS(buffer, '\xe2\x80\xa6');
			} else if (cSep === ':') {
				ffStrbufAppend(buffer, tempString);
			} else if (cSep === '<') {
				ffStrbufAppend(buffer, tempString);
				ffStrbufAppendNC(buffer, tl - tempString.length, ' ');
			} else if (cSep === '>') {
				ffStrbufAppendNC(buffer, tl - tempString.length, ' ');
				ffStrbufAppend(buffer, tempString);
			} else if (cSep === '|') {
				const padding = Math.floor((tl - tempString.length) / 2);
				ffStrbufAppendNC(buffer, padding, ' ');
				ffStrbufAppend(buffer, tempString);
				ffStrbufAppendNC(buffer, tl - tempString.length - padding, ' ');
			}
			if (trailingEscape.length > 0) ffStrbufAppend(buffer, trailingEscape);
		}
	}
	if (!display.pipe) ffStrbufAppendS(buffer, FASTFETCH_TEXT_MODIFIER_RESET);
	return true;
}

export function ffParseFormatString(ff: FF, buffer: FFstrbuf, formatstr: FFstrbuf, args: readonly FFformatarg[]): boolean {
	return parseFormatString(ff, buffer, formatstr, args);
}
export const ffStrbufClearFormat = ffStrbufClear;
