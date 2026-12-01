// fastfetch 2.71.0 src/modules/cpuusage/cpuusage.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs, ffJsonConfigParseUInt32 } from '../../common/impl/jsonconfig';
import { ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, type FFPercentageModuleConfig, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_mut_obj_add_arr, yyjson_mut_arr_add_real, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_str, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffGetCpuUsageResult, ffPrepareCPUUsage } from '../../detection/cpuusage/cpuusage_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFCPUUsageOptions { moduleArgs: FFModuleArgs; separate: boolean; percent: FFPercentageModuleConfig; waitTime: number }

async function ffPrintCPUUsage(ff: FF, options: FFCPUUsageOptions): Promise<boolean> {
	const percentages: number[] = [];
	const error = await ffGetCpuUsageResult(ff, options, percentages);
	const name = ffModuleDisplayName(ff, ffCPUUsageModuleInfo);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	let maxValue = -999, minValue = 999, sumValue = 0;
	let maxIndex = 999, minIndex = 999;
	let index = 0, valueCount = 0;
	for (const percent of percentages) {
		if (percent === percent) {
			sumValue += percent;
			if (percent > maxValue) { maxValue = percent; maxIndex = index; }
			if (percent < minValue) { minValue = percent; minIndex = index; }
			++valueCount;
		}
		++index;
	}
	const avgValue = sumValue / valueCount;
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		const str = new FFstrbuf();
		if (!options.separate) {
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, str, avgValue, options.percent, options.moduleArgs);
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) {
				if (str.length > 0) ffStrbufAppendC(str, ' ');
				ffPercentAppendNum(ff, str, avgValue, options.percent, str.length > 0, options.moduleArgs);
			}
		} else {
			for (const percent of percentages) {
				if (str.length > 0) ffStrbufAppendC(str, ' ');
				ffPercentAppendNum(ff, str, percent, options.percent, false, options.moduleArgs);
			}
		}
		ffStrbufPutTo(ff, str);
	} else {
		const num = (v: number): FFstrbuf => { const b = new FFstrbuf(); if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, b, v, options.percent, false, options.moduleArgs); return b; };
		const bar = (v: number): FFstrbuf => { const b = new FFstrbuf(); if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, b, v, options.percent, options.moduleArgs); return b; };
		const avgNum = num(avgValue), avgBar = bar(avgValue), minNum = num(minValue), minBar = bar(minValue), maxNum = num(maxValue), maxBar = bar(maxValue);
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(avgNum, 'avg'), FF_ARG.sb(maxNum, 'max'), FF_ARG.uint(maxIndex, 'max-index'), FF_ARG.sb(minNum, 'min'), FF_ARG.uint(minIndex, 'min-index'),
			FF_ARG.sb(avgBar, 'avg-bar'), FF_ARG.sb(maxBar, 'max-bar'), FF_ARG.sb(minBar, 'min-bar'),
		]);
	}
	return true;
}

function ffParseCPUUsageJsonObject(ff: FF, options: FFCPUUsageOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'separate')) { options.separate = yyjson_get_bool(val); continue; }
		if (unsafe_yyjson_equals_str(key, 'waitTime')) {
			const waitTime = ffJsonConfigParseUInt32(val, 0xffffffff);
			if (waitTime === null) {
				ffPrintError(ff, ffModuleDisplayName(ff, ffCPUUsageModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, "Property 'waitTime' must be a non-negative integer no greater than 4294967295");
				continue;
			}
			options.waitTime = waitTime;
			continue;
		}
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffCPUUsageModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateCPUUsageJsonConfig(_ff: FF, options: FFCPUUsageOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_bool(doc, module, 'separate', options.separate);
	ffPercentGenerateJsonConfig(doc, module, options.percent);
	yyjson_mut_obj_add_uint(doc, module, 'waitTime', options.waitTime);
}

async function ffGenerateCPUUsageJsonResult(ff: FF, options: FFCPUUsageOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const percentages: number[] = [];
	const error = await ffGetCpuUsageResult(ff, options, percentages);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const result = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const percent of percentages) yyjson_mut_arr_add_real(doc, result, percent);
	return true;
}

export const ffCPUUsageModuleInfo = defineModule<FFCPUUsageOptions>('CPUUsage', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('CPUUsage')), separate: false, percent: { green: 50, yellow: 80, type: 0 }, waitTime: 200 }),
	destroyOptions: () => {},
	parseJsonObject: ffParseCPUUsageJsonObject,
	printModule: ffPrintCPUUsage,
	generateJsonResult: ffGenerateCPUUsageJsonResult,
	generateJsonConfig: ffGenerateCPUUsageJsonConfig,
	// the rate is derived from the CPU's own counters; no options are involved
	prepare: { parse: false, run: async (ff) => { await ffPrepareCPUUsage(ff); } },
});
