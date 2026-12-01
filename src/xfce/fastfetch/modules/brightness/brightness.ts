// fastfetch 2.71.0 src/modules/brightness/brightness.c
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendS, ffStrbufClear } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import {
	unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_get_uint, yyjson_is_null, yyjson_mut_arr, yyjson_mut_arr_add_obj, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_null,
	yyjson_mut_obj_add_real, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_mut_obj_add_val, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal,
} from '../../3rdparty/yyjson';
import { ffDetectBrightness, FF_BRIGHTNESS_DDCCI_SLEEP_SKIP, type FFBrightnessResult } from '../../detection/brightness/brightness_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import type { FFBrightnessOptions } from './option';

async function ffPrintBrightness(ff: FF, options: FFBrightnessOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffBrightnessModuleInfo);
	const result: FFBrightnessResult[] = [];
	const error = await ffDetectBrightness(ff, options, result);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (result.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'No result is detected.'); return false; }
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;
	if (options.compact) {
		const str = new FFstrbuf();
		for (const item of result) {
			if (str.length > 0) ffStrbufAppendC(str, ' ');
			const percent = (item.current - item.min) / (item.max - item.min) * 100;
			ffPercentAppendNum(ff, str, percent, options.percent, false, options.moduleArgs);
		}
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufPutTo(ff, str);
		return true;
	}
	const key = new FFstrbuf();
	let index = 0;
	for (const item of result) {
		if (options.moduleArgs.key.length === 0) ffStrbufAppendF(key, '%s (%s)', name, item.name.chars);
		else {
			const moduleIndex = result.length === 1 ? 0 : index + 1;
			ffParseFormatString(ff, key, options.moduleArgs.key, [
				FF_ARG.uint(moduleIndex, 'index'), FF_ARG.sb(item.name, 'name'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
			]);
		}
		const percent = (item.current - item.min) / (item.max - item.min) * 100;
		if (options.moduleArgs.outputFormat.length === 0) {
			const str = new FFstrbuf();
			ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, str, percent, options.percent, options.moduleArgs);
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) {
				if (str.length > 0) ffStrbufAppendC(str, ' ');
				ffPercentAppendNum(ff, str, percent, options.percent, str.length > 0, options.moduleArgs);
			}
			ffStrbufAppendS(str, item.builtin ? ' [Built-in]' : ' [External]');
			ffStrbufPutTo(ff, str);
		} else {
			const valueNum = new FFstrbuf();
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, valueNum, percent, options.percent, false, options.moduleArgs);
			const valueBar = new FFstrbuf();
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, valueBar, percent, options.percent, options.moduleArgs);
			ffPrintFormat(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
				FF_ARG.sb(valueNum, 'percentage'), FF_ARG.sb(item.name, 'name'), FF_ARG.double(item.max, 'max'), FF_ARG.double(item.min, 'min'),
				FF_ARG.double(item.current, 'current'), FF_ARG.sb(valueBar, 'percentage-bar'), FF_ARG.bool(item.builtin, 'is-builtin'),
			]);
		}
		ffStrbufClear(key);
		++index;
	}
	return true;
}
function ffParseBrightnessJsonObject(ff: FF, options: FFBrightnessOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'ddcciSleep')) {
			if (yyjson_is_null(val)) options.ddcciSleep = FF_BRIGHTNESS_DDCCI_SLEEP_SKIP;
			else options.ddcciSleep = Number(BigInt.asUintN(32, yyjson_get_uint(val)));
			continue;
		}
		if (unsafe_yyjson_equals_str(key, 'compact')) { options.compact = yyjson_get_bool(val); continue; }
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffBrightnessModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateBrightnessJsonConfig(_ff: FF, options: FFBrightnessOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	if (options.ddcciSleep === FF_BRIGHTNESS_DDCCI_SLEEP_SKIP) yyjson_mut_obj_add_null(doc, module, 'ddcciSleep');
	else yyjson_mut_obj_add_uint(doc, module, 'ddcciSleep', options.ddcciSleep);
	ffPercentGenerateJsonConfig(doc, module, options.percent);
	yyjson_mut_obj_add_bool(doc, module, 'compact', options.compact);
}
async function ffGenerateBrightnessJsonResult(ff: FF, options: FFBrightnessOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFBrightnessResult[] = [];
	const error = await ffDetectBrightness(ff, options, result);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_arr();
	yyjson_mut_obj_add_val(doc, module, 'result', arr);
	for (const item of result) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', item.name);
		yyjson_mut_obj_add_real(doc, obj, 'max', item.max);
		yyjson_mut_obj_add_real(doc, obj, 'min', item.min);
		yyjson_mut_obj_add_real(doc, obj, 'current', item.current);
		yyjson_mut_obj_add_bool(doc, obj, 'builtin', item.builtin);
	}
	return true;
}

export const ffBrightnessModuleInfo = defineModule<FFBrightnessOptions>('Brightness', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Brightness')), ddcciSleep: 10, percent: { green: 100, yellow: 100, type: 0 }, compact: false }),
	destroyOptions: () => {},
	parseJsonObject: ffParseBrightnessJsonObject,
	printModule: ffPrintBrightness,
	generateJsonResult: ffGenerateBrightnessJsonResult,
	generateJsonConfig: ffGenerateBrightnessJsonConfig,
});
