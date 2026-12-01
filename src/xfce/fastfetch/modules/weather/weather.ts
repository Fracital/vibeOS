// fastfetch 2.71.0 src/modules/weather/weather.c
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufSetJsonVal } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { unsafe_yyjson_equals_str, yyjson_get_uint, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_uint, yyjson_obj_entries, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectWeather, ffPrepareWeather } from '../../detection/weather/weather';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import type { FFWeatherOptions } from './option';

async function ffPrintWeather(ff: FF, options: FFWeatherOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffWeatherModuleInfo);
	const result = new FFstrbuf();
	const error = await ffDetectWeather(ff, options, result);
	if (error) { ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error); return false; }
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufPutTo(ff, result);
	} else ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.sb(result, 'result')]);
	return true;
}
function ffParseWeatherJsonObject(ff: FF, options: FFWeatherOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'location')) { ffStrbufSetJsonVal(options.location, val); continue; }
		if (unsafe_yyjson_equals_str(key, 'outputFormat')) { ffStrbufSetJsonVal(options.outputFormat, val); continue; }
		if (unsafe_yyjson_equals_str(key, 'timeout')) { options.timeout = Number(BigInt.asUintN(32, yyjson_get_uint(val))); continue; }
		ffPrintError(ff, ffModuleDisplayName(ff, ffWeatherModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateWeatherJsonConfig(_ff: FF, options: FFWeatherOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_strbuf(doc, module, 'location', options.location);
	yyjson_mut_obj_add_strbuf(doc, module, 'outputFormat', options.outputFormat);
	yyjson_mut_obj_add_uint(doc, module, 'timeout', options.timeout);
}
async function ffGenerateWeatherJsonResult(ff: FF, options: FFWeatherOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = new FFstrbuf();
	const error = await ffDetectWeather(ff, options, result);
	if (error) { yyjson_mut_obj_add_str(doc, module, 'error', error); return false; }
	yyjson_mut_obj_add_strbuf(doc, module, 'result', result);
	return true;
}

export const ffWeatherModuleInfo = defineModule<FFWeatherOptions>('Weather', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Weather')), location: new FFstrbuf(), outputFormat: new FFstrbuf('%t+-+%C+(%l)'), timeout: 0 }),
	destroyOptions: () => {},
	parseJsonObject: ffParseWeatherJsonObject,
	printModule: ffPrintWeather,
	generateJsonResult: ffGenerateWeatherJsonResult,
	generateJsonConfig: ffGenerateWeatherJsonConfig,
	prepare: { parse: true, run: ffPrepareWeather },
});
