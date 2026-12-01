// fastfetch 2.71.0 src/modules/zpool/zpool.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendF, ffStrbufAppendS, ffStrbufClear, ffStrbufSetF, ffStrbufSetS } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { DBL_MAX, ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, type FFPercentageModuleConfig, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { ffSizeAppendNum } from '../../common/impl/size';
import { yyjson_mut_arr_add_obj, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_null, yyjson_mut_obj_add_real, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectZpool, type FFZpoolResult } from '../../detection/zpool/zpool';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFZpoolOptions { moduleArgs: FFModuleArgs; percent: FFPercentageModuleConfig }

function printZpool(ff: FF, options: FFZpoolOptions, result: FFZpoolResult, index: number): void {
	const name = ffModuleDisplayName(ff, ffZpoolModuleInfo);
	const buffer = new FFstrbuf();
	if (options.moduleArgs.key.length === 0) {
		if (result.name.length > 0) ffStrbufSetF(buffer, '%s (%s)', name, result.name.chars);
		else ffStrbufSetS(buffer, name);
	} else {
		ffStrbufClear(buffer);
		ffParseFormatString(ff, buffer, options.moduleArgs.key, [
			FF_ARG.uint8(index, 'index'), FF_ARG.sb(result.name, 'name'), FF_ARG.uint64(result.guid, 'guid'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
		]);
	}
	const usedPretty = new FFstrbuf();
	ffSizeAppendNum(ff, result.used, usedPretty);
	const allocatedPretty = new FFstrbuf();
	ffSizeAppendNum(ff, result.allocated, allocatedPretty);
	const totalPretty = new FFstrbuf();
	ffSizeAppendNum(ff, result.total, totalPretty);
	const usedPercentage = result.total > 0n ? Number(result.used) / Number(result.total) * 100.0 : 0;
	const allocatedPercentage = result.total > 0n ? Number(result.allocated) / Number(result.total) * 100.0 : 0;
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;

	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, buffer.chars, index, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
		ffStrbufClear(buffer);
		ffStrbufSetF(buffer, '%s / %s (', usedPretty.chars, totalPretty.chars);
		ffPercentAppendNum(ff, buffer, usedPercentage, options.percent, false, options.moduleArgs);
		ffStrbufAppendS(buffer, ', ');
		ffPercentAppendNum(ff, buffer, allocatedPercentage, options.percent, false, options.moduleArgs);
		ffStrbufAppendS(buffer, ' allocated, ');
		ffPercentAppendNum(ff, buffer, result.fragmentation, options.percent, false, options.moduleArgs);
		ffStrbufAppendF(buffer, ' frag) - %s', result.state.chars);
		if (result.readOnly) ffStrbufAppendS(buffer, ' [Read-only]');
		ffStrbufPutTo(ff, buffer);
	} else {
		const usedPercentageNum = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, usedPercentageNum, usedPercentage, options.percent, false, options.moduleArgs);
		const usedPercentageBar = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, usedPercentageBar, usedPercentage, options.percent, options.moduleArgs);
		const allocatedPercentageNum = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, allocatedPercentageNum, allocatedPercentage, options.percent, false, options.moduleArgs);
		const allocatedPercentageBar = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, allocatedPercentageBar, allocatedPercentage, options.percent, options.moduleArgs);
		const fragPercentageNum = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, fragPercentageNum, result.fragmentation, options.percent, false, options.moduleArgs);
		const fragPercentageBar = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, fragPercentageBar, result.fragmentation, options.percent, options.moduleArgs);
		ffPrintFormat(ff, buffer.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY, [
			FF_ARG.sb(result.name, 'name'), FF_ARG.uint64(result.guid, 'guid'), FF_ARG.sb(result.state, 'state'), FF_ARG.sb(usedPretty, 'size-used'),
			FF_ARG.sb(allocatedPretty, 'size-allocated'), FF_ARG.sb(totalPretty, 'size-total'), FF_ARG.sb(usedPercentageNum, 'used-percentage'),
			FF_ARG.sb(allocatedPercentageNum, 'allocated-percentage'), FF_ARG.sb(fragPercentageNum, 'frag-percentage'), FF_ARG.sb(usedPercentageBar, 'used-percentage-bar'),
			FF_ARG.sb(allocatedPercentageBar, 'allocated-percentage-bar'), FF_ARG.sb(fragPercentageBar, 'frag-percentage-bar'), FF_ARG.bool(result.readOnly, 'is-readonly'),
		]);
	}
}

async function ffPrintZpool(ff: FF, options: FFZpoolOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffZpoolModuleInfo);
	const results: FFZpoolResult[] = [];
	const error = await ffDetectZpool(ff, results);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (results.length === 0) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', 'No zpool found'); return false; }
	for (let i = 0; i < results.length; i++) printZpool(ff, options, results[i], results.length === 1 ? 0 : (i + 1) & 0xff);
	return true;
}
function ffParseZpoolJsonObject(ff: FF, options: FFZpoolOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffZpoolModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateZpoolJsonConfig(_ff: FF, options: FFZpoolOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	ffPercentGenerateJsonConfig(doc, module, options.percent);
}
async function ffGenerateZpoolJsonResult(ff: FF, _options: FFZpoolOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const results: FFZpoolResult[] = [];
	const error = await ffDetectZpool(ff, results);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const zpool of results) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', zpool.name);
		yyjson_mut_obj_add_strbuf(doc, obj, 'state', zpool.state);
		yyjson_mut_obj_add_uint(doc, obj, 'guid', zpool.guid);
		yyjson_mut_obj_add_uint(doc, obj, 'used', zpool.used);
		yyjson_mut_obj_add_uint(doc, obj, 'allocated', zpool.allocated);
		yyjson_mut_obj_add_uint(doc, obj, 'total', zpool.total);
		if (zpool.fragmentation !== -DBL_MAX) yyjson_mut_obj_add_real(doc, obj, 'fragmentation', zpool.fragmentation);
		else yyjson_mut_obj_add_null(doc, obj, 'fragmentation');
		yyjson_mut_obj_add_bool(doc, obj, 'readOnly', zpool.readOnly);
	}
	return true;
}

export const ffZpoolModuleInfo = defineModule<FFZpoolOptions>('Zpool', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Zpool')), percent: { green: 50, yellow: 80, type: 0 } }),
	destroyOptions: () => {},
	parseJsonObject: ffParseZpoolJsonObject,
	printModule: ffPrintZpool,
	generateJsonResult: ffGenerateZpoolJsonResult,
	generateJsonConfig: ffGenerateZpoolJsonConfig,
});
