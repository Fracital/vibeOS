// fastfetch 2.71.0 src/common/percent.h and src/common/impl/percent.c.
import type { FF } from './ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendS, ffStrbufIgnCaseEqualS } from './FFstrbuf';
import type { FFModuleArgs } from './option';
import { ffOptionParseUInt32 } from './option';
import { FF_COLOR_FG_LIGHT_BLACK, FASTFETCH_TEXT_MODIFIER_RESET } from './color';
import { FFSpaceBeforeUnitType } from './instance';
import { ffStrEqualsIgnCase, ffStrStartsWithIgnCase } from './strutil';
import { sprintf } from './libc';
import { type YyjsonVal, type YyjsonMutDoc, yyjson_is_uint, yyjson_get_uint, yyjson_is_arr, yyjson_arr_items, yyjson_get_str, yyjson_is_obj, yyjson_obj_get, yyjson_get_int, unsafe_yyjson_equals_str, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_uint } from '../3rdparty/yyjson';

export type FFPercentageTypeFlags = number;
export const FF_PERCENTAGE_TYPE_NONE = 0;
export const FF_PERCENTAGE_TYPE_NUM_BIT = 1 << 0;
export const FF_PERCENTAGE_TYPE_BAR_BIT = 1 << 1;
export const FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT = 1 << 2;
export const FF_PERCENTAGE_TYPE_NUM_COLOR_BIT = 1 << 3;
export const FF_PERCENTAGE_TYPE_BAR_MONOCHROME_BIT = 1 << 4;
export interface FFPercentageModuleConfig { green: number; yellow: number; type: FFPercentageTypeFlags }
export const DBL_MAX = Number.MAX_VALUE;

export const ffRssiToSignalQuality = (rssi: number): number => (rssi >= -50 ? 100 : rssi <= -100 ? 0 : (rssi + 100) * 2);

function appendOutputColor(ff: FF, buffer: FFstrbuf, module: FFModuleArgs): void {
	if (module.outputColor.length) ffStrbufAppendF(buffer, '\x1b[%sm', module.outputColor.chars);
	else if (ff.instance.config.display.colorOutput.length) ffStrbufAppendF(buffer, '\x1b[%sm', ff.instance.config.display.colorOutput.chars);
}

// [error, flags]; uint flags are stored as uint8
export function ffPercentParseTypeJsonConfig(jsonVal: YyjsonVal | null, result: { type: number }): string | null {
	if (yyjson_is_uint(jsonVal)) { result.type = Number(yyjson_get_uint(jsonVal) & 0xffn); return null; }
	if (yyjson_is_arr(jsonVal)) {
		let flags = 0;
		for (const item of yyjson_arr_items(jsonVal)) {
			const flag = yyjson_get_str(item);
			if (flag === null) return 'Error: percent.type: invalid flag string';
			if (ffStrEqualsIgnCase(flag, 'num')) flags |= FF_PERCENTAGE_TYPE_NUM_BIT;
			else if (ffStrEqualsIgnCase(flag, 'bar')) flags |= FF_PERCENTAGE_TYPE_BAR_BIT;
			else if (ffStrEqualsIgnCase(flag, 'hide-others')) flags |= FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT;
			else if (ffStrEqualsIgnCase(flag, 'num-color')) flags |= FF_PERCENTAGE_TYPE_NUM_COLOR_BIT;
			else if (ffStrEqualsIgnCase(flag, 'bar-monochrome')) flags |= FF_PERCENTAGE_TYPE_BAR_MONOCHROME_BIT;
			else return 'Error: percent.type: unknown flag string';
		}
		result.type = flags;
		return null;
	}
	return 'Error: usage: percent.type must be a number or an array of strings';
}

const u8 = (v: number): number => v & 0xff;

export function ffPercentAppendBar(ff: FF, buffer: FFstrbuf, percent: number, config: FFPercentageModuleConfig, module: FFModuleArgs): void {
	const green = config.green, yellow = config.yellow;
	const options = ff.instance.config.display;
	const borderAsValue = options.barBorderLeftElapsed.length > 0 && options.barBorderRightElapsed.length > 0;
	if (!borderAsValue && options.barBorderLeft.length) {
		if (!options.pipe && options.barColorBorder.length > 0) ffStrbufAppendF(buffer, '\x1b[%sm', options.barColorBorder.chars);
		ffStrbufAppend(buffer, options.barBorderLeft);
	}
	const width = options.barWidth;
	if (percent === -DBL_MAX) {
		if (!options.pipe && options.barColorTotal.length > 0) ffStrbufAppendS(buffer, '\x1b[' + FF_COLOR_FG_LIGHT_BLACK + 'm');
		for (let i = 0; i < width; ++i)
			ffStrbufAppend(buffer, borderAsValue && i === 0 ? options.barBorderLeft : borderAsValue && i === width - 1 ? options.barBorderRight : options.barCharTotal);
	} else {
		const colorGreen = options.percentColorGreen.chars, colorYellow = options.percentColorYellow.chars, colorRed = options.percentColorRed.chars;
		const percentType = config.type === 0 ? options.percentType : config.type;
		let blocksPercent = 0;
		if (percent > 0) {
			const blocks = percent / 100.0 * width + 0.5;
			blocksPercent = u8(blocks >= width ? width : Math.trunc(blocks));
		}
		const autoColorElapsed = ffStrbufIgnCaseEqualS(options.barColorElapsed, 'auto');
		const monochrome = (percentType & FF_PERCENTAGE_TYPE_BAR_MONOCHROME_BIT) !== 0 || !autoColorElapsed;
		if (!options.pipe && options.barColorElapsed.length > 0 && monochrome) {
			let color: string;
			if (!autoColorElapsed) color = options.barColorElapsed.chars;
			else if (green <= yellow) color = percent < green ? colorGreen : percent < yellow ? colorYellow : colorRed;
			else color = percent < yellow ? colorRed : percent < green ? colorYellow : colorGreen;
			ffStrbufAppendF(buffer, '\x1b[%sm', color);
		}
		for (let i = 0; i < blocksPercent; ++i) {
			if (!options.pipe && options.barColorElapsed.length > 0 && !monochrome) {
				const section1Begin = Math.trunc((green <= yellow ? green : yellow) / 100.0 * width + 0.5) >>> 0;
				const section2Begin = Math.trunc((green > yellow ? green : yellow) / 100.0 * width + 0.5) >>> 0;
				if (i === section2Begin) ffStrbufAppendF(buffer, '\x1b[%sm', green > yellow ? colorGreen : colorRed);
				else if (i === section1Begin) ffStrbufAppendF(buffer, '\x1b[%sm', colorYellow);
				else if (i === 0) ffStrbufAppendF(buffer, '\x1b[%sm', green <= yellow ? colorGreen : colorRed);
			}
			ffStrbufAppend(buffer, borderAsValue && i === 0 ? options.barBorderLeftElapsed : borderAsValue && i === width - 1 ? options.barBorderRightElapsed : options.barCharElapsed);
		}
		if (blocksPercent < width) {
			if (!options.pipe && options.barColorTotal.length > 0) ffStrbufAppendF(buffer, '\x1b[%sm', options.barColorTotal.chars);
			for (let i = blocksPercent; i < width; ++i)
				ffStrbufAppend(buffer, borderAsValue && i === 0 ? options.barBorderLeft : borderAsValue && i === width - 1 ? options.barBorderRight : options.barCharTotal);
		}
	}
	if (!borderAsValue && options.barBorderRight.length) {
		if (!options.pipe && options.barColorBorder.length > 0) ffStrbufAppendF(buffer, '\x1b[%sm', options.barColorBorder.chars);
		ffStrbufAppend(buffer, options.barBorderRight);
	}
	if (!options.pipe && (options.barColorElapsed.length > 0 || options.barColorTotal.length > 0 || options.barColorBorder.length > 0)) {
		ffStrbufAppendS(buffer, FASTFETCH_TEXT_MODIFIER_RESET);
		appendOutputColor(ff, buffer, module);
	}
}

export function ffPercentAppendNum(ff: FF, buffer: FFstrbuf, percent: number, config: FFPercentageModuleConfig, parentheses: boolean, module: FFModuleArgs): void {
	const green = config.green, yellow = config.yellow;
	const options = ff.instance.config.display;
	const percentType = config.type === 0 ? options.percentType : config.type;
	const colored = (percentType & FF_PERCENTAGE_TYPE_NUM_COLOR_BIT) !== 0;
	if (parentheses) ffStrbufAppendC(buffer, '(');
	if (colored && !options.pipe) {
		const colorGreen = options.percentColorGreen.chars, colorYellow = options.percentColorYellow.chars, colorRed = options.percentColorRed.chars;
		if (percent === -DBL_MAX) ffStrbufAppendS(buffer, '\x1b[' + FF_COLOR_FG_LIGHT_BLACK + 'm');
		else if (green <= yellow) ffStrbufAppendF(buffer, '\x1b[%sm', percent > yellow ? colorRed : percent > green ? colorYellow : colorGreen);
		else ffStrbufAppendF(buffer, '\x1b[%sm', percent < yellow ? colorRed : percent < green ? colorYellow : colorGreen);
	}
	if (percent === -DBL_MAX) ffStrbufAppendS(buffer, '-');
	else ffStrbufAppendF(buffer, '%*.*f%s%%', options.percentWidth, options.percentNdigits, percent, options.percentSpaceBeforeUnit === FFSpaceBeforeUnitType.ALWAYS ? ' ' : '');
	if (colored && !options.pipe) {
		ffStrbufAppendS(buffer, FASTFETCH_TEXT_MODIFIER_RESET);
		appendOutputColor(ff, buffer, module);
	}
	if (parentheses) ffStrbufAppendC(buffer, ')');
}

export function ffPercentParseCommandOptions(ff: FF, key: string, subkey: string, value: string | null, config: FFPercentageModuleConfig): boolean {
	if (!ffStrStartsWithIgnCase(subkey, 'percent-')) return false;
	subkey = subkey.slice('percent-'.length);
	if (ffStrEqualsIgnCase(subkey, 'green') || ffStrEqualsIgnCase(subkey, 'yellow')) {
		const num = ffOptionParseUInt32(ff, key, value);
		if (num > 100) {
			ff.err(sprintf('Error: usage: %s must be between 0 and 100\n', key));
			ff.exit(480);
		}
		if (ffStrEqualsIgnCase(subkey, 'green')) config.green = num; else config.yellow = num;
		return true;
	}
	if (ffStrEqualsIgnCase(subkey, 'type')) { config.type = u8(ffOptionParseUInt32(ff, key, value)); return true; }
	return false;
}

export function ffPercentParseJsonObject(ff: FF, key: YyjsonVal, value: YyjsonVal, config: FFPercentageModuleConfig): boolean {
	if (!unsafe_yyjson_equals_str(key, 'percent')) return false;
	if (!yyjson_is_obj(value)) {
		ff.err(sprintf('Error: usage: %s must be an object\n', (key as { v: string }).v));
		ff.exit(480);
	}
	const greenVal = yyjson_obj_get(value, 'green');
	if (greenVal) {
		const num = yyjson_get_int(greenVal);
		if (num < 0 || num > 100) { ff.err('Error: usage: percent.green must be between 0 and 100\n'); ff.exit(480); }
		config.green = num;
	}
	const yellowVal = yyjson_obj_get(value, 'yellow');
	if (yellowVal) {
		const num = yyjson_get_int(yellowVal);
		if (num < 0 || num > 100) { ff.err('Error: usage: percent.yellow must be between 0 and 100\n'); ff.exit(480); }
		config.yellow = num;
	}
	const typeVal = yyjson_obj_get(value, 'type');
	if (typeVal) {
		const r = { type: config.type };
		const error = ffPercentParseTypeJsonConfig(typeVal, r);
		if (error) { ff.err(error); ff.exit(480); }
		config.type = r.type;
	}
	return true;
}

export function ffPercentGenerateJsonConfig(doc: YyjsonMutDoc, module: YyjsonVal, config: FFPercentageModuleConfig): void {
	const percent = yyjson_mut_obj_add_obj(doc, module, 'percent');
	yyjson_mut_obj_add_uint(doc, percent, 'green', config.green);
	yyjson_mut_obj_add_uint(doc, percent, 'yellow', config.yellow);
	yyjson_mut_obj_add_uint(doc, percent, 'type', config.type);
}
