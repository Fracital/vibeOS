// fastfetch 2.71.0 src/modules/swap/swap.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendS, ffStrbufClear, ffStrbufSetF, ffStrbufSetS, ffStrbufTrimRight } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffSizeAppendNum } from '../../common/impl/size';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, type FFPercentageModuleConfig, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_mut_obj_add_arr, yyjson_mut_arr_add_obj, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectSwap, type FFSwapResult } from '../../detection/swap/swap_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFSwapOptions { moduleArgs: FFModuleArgs; percent: FFPercentageModuleConfig; separate: boolean }

function printSwap(ff: FF, options: FFSwapOptions, index: number, totalCount: number, storage: FFSwapResult): void {
	const name = ffModuleDisplayName(ff, ffSwapModuleInfo);
	const key = new FFstrbuf();
	if (options.moduleArgs.key.length === 0) {
		if (storage.name.length > 0) ffStrbufSetF(key, '%s (%s)', name, storage.name.chars);
		else ffStrbufSetS(key, name);
	} else {
		ffStrbufClear(key);
		ffParseFormatString(ff, key, options.moduleArgs.key, [
			FF_ARG.uint8(index, 'index'), FF_ARG.sb(storage.name, 'name'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
		]);
	}
	const usedPretty = new FFstrbuf();
	ffSizeAppendNum(ff, storage.bytesUsed, usedPretty);
	const totalPretty = new FFstrbuf();
	ffSizeAppendNum(ff, storage.bytesTotal, totalPretty);
	const percentage = storage.bytesTotal === 0n ? 0 : Number(storage.bytesUsed) / Number(storage.bytesTotal) * 100.0;
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, key.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
		const str = new FFstrbuf();
		if (storage.bytesTotal === 0n) {
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) {
				ffPercentAppendBar(ff, str, 0, options.percent, options.moduleArgs);
				ffStrbufAppendC(str, ' ');
			}
			if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT)) ffStrbufAppendS(str, totalCount ? 'Unused' : 'Disabled');
			else ffPercentAppendNum(ff, str, 0, options.percent, str.length > 0, options.moduleArgs);
		} else {
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) {
				ffPercentAppendBar(ff, str, percentage, options.percent, options.moduleArgs);
				ffStrbufAppendC(str, ' ');
			}
			if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT)) ffStrbufAppendF(str, '%s / %s ', usedPretty.chars, totalPretty.chars);
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, str, percentage, options.percent, str.length > 0, options.moduleArgs);
		}
		ffStrbufTrimRight(str, ' ');
		ffStrbufPutTo(ff, str);
	} else {
		const percentageNum = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, percentageNum, percentage, options.percent, false, options.moduleArgs);
		const percentageBar = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, percentageBar, percentage, options.percent, options.moduleArgs);
		ffPrintFormat(ff, key.chars, index, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
			FF_ARG.sb(usedPretty, 'used'), FF_ARG.sb(totalPretty, 'total'), FF_ARG.sb(percentageNum, 'percentage'),
			FF_ARG.sb(percentageBar, 'percentage-bar'), FF_ARG.sb(storage.name, 'name'),
		]);
	}
}

async function ffPrintSwap(ff: FF, options: FFSwapOptions): Promise<boolean> {
	const result: FFSwapResult[] = [];
	const error = await ffDetectSwap(ff, result);
	if (error) {
		ffPrintError(ff, ffModuleDisplayName(ff, ffSwapModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (options.separate && result.length > 0) {
		let index = 0;
		for (const storage of result) {
			index = (index + 1) & 0xff;
			printSwap(ff, options, index, result.length, storage);
		}
	} else {
		const total: FFSwapResult = { name: new FFstrbuf(), bytesUsed: 0n, bytesTotal: 0n };
		for (const storage of result) {
			total.bytesUsed = BigInt.asUintN(64, total.bytesUsed + storage.bytesUsed);
			total.bytesTotal = BigInt.asUintN(64, total.bytesTotal + storage.bytesTotal);
		}
		printSwap(ff, options, 0, result.length, total);
	}
	return true;
}

function ffParseSwapJsonObject(ff: FF, options: FFSwapOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		if (unsafe_yyjson_equals_str(key, 'separate')) { options.separate = yyjson_get_bool(val); continue; }
		ffPrintError(ff, ffModuleDisplayName(ff, ffSwapModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateSwapJsonConfig(_ff: FF, options: FFSwapOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffPercentGenerateJsonConfig(doc, module, options.percent);
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_bool(doc, module, 'separate', options.separate);
}

async function ffGenerateSwapJsonResult(ff: FF, _options: FFSwapOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFSwapResult[] = [];
	const error = await ffDetectSwap(ff, result);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const storage of result) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', storage.name);
		yyjson_mut_obj_add_uint(doc, obj, 'used', storage.bytesUsed);
		yyjson_mut_obj_add_uint(doc, obj, 'total', storage.bytesTotal);
	}
	return true;
}

export const ffSwapModuleInfo = defineModule<FFSwapOptions>('Swap', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Swap')), percent: { green: 50, yellow: 80, type: 0 }, separate: false }),
	destroyOptions: () => {},
	parseJsonObject: ffParseSwapJsonObject,
	printModule: ffPrintSwap,
	generateJsonResult: ffGenerateSwapJsonResult,
	generateJsonConfig: ffGenerateSwapJsonConfig,
});
