// fastfetch 2.71.0 src/modules/memory/memory.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendF, ffStrbufTrimRight } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffSizeAppendNum } from '../../common/impl/size';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, type FFPercentageModuleConfig, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectMemory, type FFMemoryResult } from '../../detection/memory/memory_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFMemoryOptions { moduleArgs: FFModuleArgs; percent: FFPercentageModuleConfig }

async function ffPrintMemory(ff: FF, options: FFMemoryOptions): Promise<boolean> {
	const storage: FFMemoryResult = { bytesUsed: 0n, bytesTotal: 0n };
	const error = await ffDetectMemory(ff, storage);
	const name = ffModuleDisplayName(ff, ffMemoryModuleInfo);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	const usedPretty = new FFstrbuf();
	ffSizeAppendNum(ff, storage.bytesUsed, usedPretty);
	const totalPretty = new FFstrbuf();
	ffSizeAppendNum(ff, storage.bytesTotal, totalPretty);
	const percentage = storage.bytesTotal === 0n ? 0 : Number(storage.bytesUsed) / Number(storage.bytesTotal) * 100.0;
	const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		if (storage.bytesTotal === 0n) ff.out('Disabled\n');
		else {
			const str = new FFstrbuf();
			if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) {
				ffPercentAppendBar(ff, str, percentage, options.percent, options.moduleArgs);
				ffStrbufAppendC(str, ' ');
			}
			if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT)) ffStrbufAppendF(str, '%s / %s ', usedPretty.chars, totalPretty.chars);
			if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, str, percentage, options.percent, str.length > 0, options.moduleArgs);
			ffStrbufTrimRight(str, ' ');
			ffStrbufPutTo(ff, str);
		}
	} else {
		const percentageNum = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) ffPercentAppendNum(ff, percentageNum, percentage, options.percent, false, options.moduleArgs);
		const percentageBar = new FFstrbuf();
		if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, percentageBar, percentage, options.percent, options.moduleArgs);
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(usedPretty, 'used'), FF_ARG.sb(totalPretty, 'total'), FF_ARG.sb(percentageNum, 'percentage'), FF_ARG.sb(percentageBar, 'percentage-bar'),
		]);
	}
	return true;
}

function ffParseMemoryJsonObject(ff: FF, options: FFMemoryOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffMemoryModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateMemoryJsonConfig(_ff: FF, options: FFMemoryOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	ffPercentGenerateJsonConfig(doc, module, options.percent);
}

async function ffGenerateMemoryJsonResult(ff: FF, _options: FFMemoryOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const storage: FFMemoryResult = { bytesUsed: 0n, bytesTotal: 0n };
	const error = await ffDetectMemory(ff, storage);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_uint(doc, obj, 'total', storage.bytesTotal);
	yyjson_mut_obj_add_uint(doc, obj, 'used', storage.bytesUsed);
	return true;
}

export const ffMemoryModuleInfo = defineModule<FFMemoryOptions>('Memory', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Memory')), percent: { green: 50, yellow: 80, type: 0 } }),
	destroyOptions: () => {},
	parseJsonObject: ffParseMemoryJsonObject,
	printModule: ffPrintMemory,
	generateJsonResult: ffGenerateMemoryJsonResult,
	generateJsonConfig: ffGenerateMemoryJsonConfig,
});
