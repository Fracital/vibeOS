// fastfetch 2.71.0 src/modules/loadavg/loadavg.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendF, ffStrbufClear, ffStrbufSetF } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT, FF_PRINT_TYPE_NO_CUSTOM_KEY } from '../../common/impl/printing';
import { FF_ARG, ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs, ffJsonConfigParseUInt32 } from '../../common/impl/jsonconfig';
import { ffPercentAppendBar, ffPercentAppendNum, ffPercentGenerateJsonConfig, ffPercentParseJsonObject, type FFPercentageModuleConfig, FF_PERCENTAGE_TYPE_BAR_BIT, FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT, FF_PERCENTAGE_TYPE_NUM_BIT } from '../../common/percent';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_mut_obj_add_arr, yyjson_mut_arr_add_real, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_str, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectLoadavg } from '../../detection/loadavg/loadavg_linux';
import { ffCPUResultCreate, ffDetectCPU } from '../../detection/cpu/cpu_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import type { FFCPUOptions } from '../cpu/cpu';

export interface FFLoadavgOptions { moduleArgs: FFModuleArgs; percent: FFPercentageModuleConfig; ndigits: number; compact: boolean }

async function ffPrintLoadavg(ff: FF, options: FFLoadavgOptions): Promise<boolean> {
	const result = [NaN, NaN, NaN];
	const error = await ffDetectLoadavg(ff, result);
	const name = ffModuleDisplayName(ff, ffLoadavgModuleInfo);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		if (options.compact) {
			ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
			ff.out(sprintf('%.*f, %.*f, %.*f\n', options.ndigits, result[0], options.ndigits, result[1], options.ndigits, result[2]));
		} else {
			const cpu = ffCPUResultCreate();
			// (FFCPUOptions) {}: every member zero
			const cpuOptions = { moduleArgs: null, tempSensor: new FFstrbuf(), temp: false, tempConfig: { green: 0, yellow: 0 }, showPeCoreCount: false } as unknown as FFCPUOptions;
			await ffDetectCPU(ff, cpuOptions, cpu);
			const buffer = new FFstrbuf();
			for (let index = 0; index < 3; index++) {
				const duration = index === 0 ? 1 : index === 1 ? 5 : 15;
				if (options.moduleArgs.key.length === 0) ffStrbufSetF(buffer, '%s (%d min)', name, duration);
				else {
					ffStrbufClear(buffer);
					ffParseFormatString(ff, buffer, options.moduleArgs.key, [
						FF_ARG.uint(index, 'index'), FF_ARG.uint(duration, 'duration'), FF_ARG.sb(options.moduleArgs.keyIcon, 'icon'), FF_ARG.str(name, 'module-name'),
					]);
				}
				ffPrintLogoAndKey(ff, buffer.chars, 0, options.moduleArgs, FF_PRINT_TYPE_NO_CUSTOM_KEY);
				ffStrbufClear(buffer);
				const percent = result[index] * 100 / cpu.coresOnline;
				const percentType = options.percent.type === 0 ? ff.instance.config.display.percentType : options.percent.type;
				if (percentType & FF_PERCENTAGE_TYPE_BAR_BIT) ffPercentAppendBar(ff, buffer, percent, options.percent, options.moduleArgs);
				if (!(percentType & FF_PERCENTAGE_TYPE_HIDE_OTHERS_BIT)) {
					if (buffer.length > 0) ffStrbufAppendC(buffer, ' ');
					ffStrbufAppendF(buffer, '%.*f', options.ndigits, result[index]);
				}
				if (percentType & FF_PERCENTAGE_TYPE_NUM_BIT) {
					if (buffer.length > 0) ffStrbufAppendC(buffer, ' ');
					ffPercentAppendNum(ff, buffer, percent, options.percent, buffer.length > 0, options.moduleArgs);
				}
				ffStrbufPutTo(ff, buffer);
			}
		}
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.double(result[0], 'loadavg1'), FF_ARG.double(result[1], 'loadavg2'), FF_ARG.double(result[2], 'loadavg3'),
		]);
	}
	return true;
}

function ffParseLoadavgJsonObject(ff: FF, options: FFLoadavgOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'ndigits')) {
			const ndigits = ffJsonConfigParseUInt32(val, 9);
			if (ndigits === null) {
				ffPrintError(ff, ffModuleDisplayName(ff, ffLoadavgModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, "Property 'ndigits' must be an integer between 0 and 9");
				continue;
			}
			options.ndigits = ndigits & 0xff;
			continue;
		}
		if (unsafe_yyjson_equals_str(key, 'compact')) { options.compact = yyjson_get_bool(val); continue; }
		if (ffPercentParseJsonObject(ff, key, val, options.percent)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffLoadavgModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateLoadavgJsonConfig(_ff: FF, options: FFLoadavgOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_uint(doc, module, 'ndigits', options.ndigits);
	yyjson_mut_obj_add_bool(doc, module, 'compact', options.compact);
	ffPercentGenerateJsonConfig(doc, module, options.percent);
}

async function ffGenerateLoadavgJsonResult(ff: FF, _options: FFLoadavgOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = [NaN, NaN, NaN];
	const error = await ffDetectLoadavg(ff, result);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (let i = 0; i < 3; i++) yyjson_mut_arr_add_real(doc, arr, result[i]);
	return true;
}

export const ffLoadavgModuleInfo = defineModule<FFLoadavgOptions>('Loadavg', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Loadavg')), percent: { green: 50, yellow: 80, type: 0 }, ndigits: 2, compact: true }),
	destroyOptions: () => {},
	parseJsonObject: ffParseLoadavgJsonObject,
	printModule: ffPrintLoadavg,
	generateJsonResult: ffGenerateLoadavgJsonResult,
	generateJsonConfig: ffGenerateLoadavgJsonConfig,
});
