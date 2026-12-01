// fastfetch 2.71.0 src/modules/colors/colors.c and option.h (the __linux__ branch)
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendF, ffStrbufAppendNC, ffStrbufAppendS, ffStrbufClear, ffStrbufSetStatic, ffStrbufTrimRight } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintCharTimes, ffPrintError, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseEnum, ffJsonConfigParseModuleArgs, ffJsonConfigParseUInt32 } from '../../common/impl/jsonconfig';
import { FASTFETCH_TEXT_MODIFIER_RESET, FF_COLOR_FG_256 } from '../../common/color';
import { ffStrStartsWith } from '../../common/strutil';
import { u8 } from '../../common/libc';
import { ffLogoPrintLine } from '../../logo/logo';
import {
	yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_is_obj, yyjson_obj_get, yyjson_is_arr, yyjson_arr_size, yyjson_arr_get,
	yyjson_mut_obj_add_str, yyjson_mut_obj_add_uint, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_arr, yyjson_mut_arr_add_uint, type YyjsonMutDoc, type YyjsonVal,
} from '../../3rdparty/yyjson';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export enum FFColorsSymbol { BLOCK, BACKGROUND, CIRCLE, DIAMOND, SQUARE, TRIANGLE, STAR }
export enum FFColorsBrightness { DEFAULT, NORMAL, LIGHT }
export interface FFColorsOptions { moduleArgs: FFModuleArgs; symbol: FFColorsSymbol; paddingLeft: number; block: { width: number; range: [number, number] }; brightness: FFColorsBrightness }

const BLOCK = u8('█');
async function ffPrintColors(ff: FF, options: FFColorsOptions): Promise<boolean> {
	const pipe = ff.instance.config.display.pipe;
	const name = ffModuleDisplayName(ff, ffColorsModuleInfo);
	let flag = false;
	const result = new FFstrbuf();
	if (options.symbol === FFColorsSymbol.BLOCK || options.symbol === FFColorsSymbol.BACKGROUND) {
		if (options.brightness !== FFColorsBrightness.LIGHT) {
			for (let i = options.block.range[0]; i <= Math.min(options.block.range[1], 7); i++) {
				if (options.symbol === FFColorsSymbol.BLOCK) {
					if (!pipe) ffStrbufAppendF(result, '\x1b[3%dm', i);
					for (let j = 0; j < options.block.width; j++) ffStrbufAppendS(result, BLOCK);
				} else {
					ffStrbufAppendF(result, '\x1b[4%dm', i);
					ffStrbufAppendNC(result, options.block.width, ' ');
				}
			}
		}
		if (result.length > 0) {
			ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
			flag = true;
			if (options.paddingLeft > 0) ffPrintCharTimes(ff, ' ', options.paddingLeft);
			if (!pipe || options.symbol === FFColorsSymbol.BACKGROUND) ffStrbufAppendS(result, FASTFETCH_TEXT_MODIFIER_RESET);
			ffStrbufPutTo(ff, result);
			ffStrbufClear(result);
		}
		if (options.symbol === FFColorsSymbol.BACKGROUND) {
			const term = ff.guest.env.TERM;
			if (term !== undefined && !ffStrStartsWith(term, 'xterm')) ffStrbufAppendS(result, '\x1b[5m');
		}
		if (options.brightness !== FFColorsBrightness.NORMAL) {
			for (let i = Math.max(options.block.range[0], 8); i <= options.block.range[1]; i++) {
				if (options.symbol === FFColorsSymbol.BLOCK) {
					if (!pipe) ffStrbufAppendF(result, '\x1b[9%dm', i - 8);
					for (let j = 0; j < options.block.width; j++) ffStrbufAppendS(result, BLOCK);
				} else {
					ffStrbufAppendF(result, '\x1b[10%dm', i - 8);
					ffStrbufAppendNC(result, options.block.width, ' ');
				}
			}
		}
	} else {
		const symbol = u8({ [FFColorsSymbol.CIRCLE]: '● ', [FFColorsSymbol.DIAMOND]: '◆ ', [FFColorsSymbol.TRIANGLE]: '▲ ', [FFColorsSymbol.SQUARE]: '■ ', [FFColorsSymbol.STAR]: '★ ' }[options.symbol as number] ?? '███ ');
		if (options.brightness === FFColorsBrightness.DEFAULT) {
			for (let i = 8; i >= 1; --i) {
				if (!pipe) ffStrbufAppendF(result, '\x1b[' + FF_COLOR_FG_256 + '%dm', i);
				ffStrbufAppendS(result, symbol);
			}
		} else {
			for (let i = 0; i <= 7; ++i) {
				if (!pipe) ffStrbufAppendF(result, '\x1b[%c%dm', options.brightness === FFColorsBrightness.NORMAL ? 51 : 57, i);
				ffStrbufAppendS(result, symbol);
			}
		}
		ffStrbufTrimRight(result, ' ');
	}
	if (result.length > 0) {
		if (flag) ffLogoPrintLine(ff);
		else { ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT); flag = true; }
		if (options.paddingLeft > 0) ffPrintCharTimes(ff, ' ', options.paddingLeft);
		if (!pipe || options.symbol === FFColorsSymbol.BACKGROUND) ffStrbufAppendS(result, FASTFETCH_TEXT_MODIFIER_RESET);
		ffStrbufPutTo(ff, result);
	}
	if (!flag) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', 'Nothing to print');
		return false;
	}
	return true;
}

function ffParseColorsJsonObject(ff: FF, options: FFColorsOptions, module: YyjsonVal): void {
	const err = (msg: string, ...a: string[]) => ffPrintError(ff, ffModuleDisplayName(ff, ffColorsModuleInfo), 0, null, FF_PRINT_TYPE_NO_CUSTOM_KEY, msg, ...a);
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		const is = (s: string) => unsafe_yyjson_equals_str(key, s);
		if (is('symbol')) {
			const [error, value] = ffJsonConfigParseEnum(val, [['block', FFColorsSymbol.BLOCK], ['background', FFColorsSymbol.BACKGROUND], ['circle', FFColorsSymbol.CIRCLE], ['diamond', FFColorsSymbol.DIAMOND], ['triangle', FFColorsSymbol.TRIANGLE], ['square', FFColorsSymbol.SQUARE], ['star', FFColorsSymbol.STAR]]);
			if (error) err('Invalid %s value: %s', key.v, error); else options.symbol = value;
			continue;
		}
		if (is('paddingLeft')) {
			const v = ffJsonConfigParseUInt32(val, 0xffffffff);
			if (v === null) err("Property 'paddingLeft' must be a non-negative integer no greater than 4294967295"); else options.paddingLeft = v;
			continue;
		}
		if (is('block')) {
			if (!yyjson_is_obj(val)) err('Invalid %s value: must be an object', key.v);
			else {
				const width = yyjson_obj_get(val, 'width');
				if (width) {
					const v = ffJsonConfigParseUInt32(width, 9);
					if (v === null || v === 0) err("Property 'block.width' must be an integer between 1 and 9"); else options.block.width = v;
				}
				const range = yyjson_obj_get(val, 'range');
				if (range) {
					if (!yyjson_is_arr(range) || yyjson_arr_size(range) !== 2) err('Invalid %s.range value: must be an array of 2 elements', key.v);
					else {
						const start = ffJsonConfigParseUInt32(yyjson_arr_get(range, 0), 15), end = start === null ? null : ffJsonConfigParseUInt32(yyjson_arr_get(range, 1), 15);
						if (start === null || end === null) err("Property '%s.range' must be an array of two integers between 0 and 15", key.v);
						else if (start > end) err('Invalid %s.range value: range[0] > range[1]', key.v);
						else options.block.range = [start, end];
					}
				}
			}
			continue;
		}
		if (is('brightness')) {
			const [error, value] = ffJsonConfigParseEnum(val, [['default', FFColorsBrightness.DEFAULT], ['normal', FFColorsBrightness.NORMAL], ['light', FFColorsBrightness.LIGHT]]);
			if (error) err('Invalid %s value: %s', key.v, error); else options.brightness = value;
			continue;
		}
		err('Unknown JSON key %s', key.v);
	}
}

function ffGenerateColorsJsonConfig(_ff: FF, options: FFColorsOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	// yyjson_mut_obj_remove_key (module, "format")
	if (module.t === 'obj') module.v = module.v.filter(([k]) => (k as { v: string }).v !== 'format');
	const names: Record<number, string> = { [FFColorsSymbol.CIRCLE]: 'circle', [FFColorsSymbol.DIAMOND]: 'diamond', [FFColorsSymbol.TRIANGLE]: 'triangle', [FFColorsSymbol.SQUARE]: 'square', [FFColorsSymbol.STAR]: 'star' };
	yyjson_mut_obj_add_str(doc, module, 'symbol', names[options.symbol] ?? 'block');
	yyjson_mut_obj_add_uint(doc, module, 'paddingLeft', options.paddingLeft);
	const block = yyjson_mut_obj_add_obj(doc, module, 'block');
	yyjson_mut_obj_add_uint(doc, block, 'width', options.block.width);
	const range = yyjson_mut_obj_add_arr(doc, block, 'range');
	for (const r of options.block.range) yyjson_mut_arr_add_uint(doc, range, r);
	yyjson_mut_obj_add_str(doc, module, 'brightness', options.brightness === FFColorsBrightness.NORMAL ? 'normal' : options.brightness === FFColorsBrightness.LIGHT ? 'light' : 'default');
}

export const ffColorsModuleInfo = defineModule<FFColorsOptions>('Colors', {
	initOptions: () => {
		const moduleArgs = ffOptionInitModuleArg(ffModuleIcon('Colors'));
		ffStrbufSetStatic(moduleArgs.key, ' ');
		return { moduleArgs, symbol: FFColorsSymbol.BACKGROUND, paddingLeft: 0, block: { width: 3, range: [0, 15] }, brightness: FFColorsBrightness.DEFAULT };
	},
	destroyOptions: () => {},
	parseJsonObject: ffParseColorsJsonObject,
	printModule: ffPrintColors,
	generateJsonResult: null,
	generateJsonConfig: ffGenerateColorsJsonConfig,
});
