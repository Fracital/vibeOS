// fastfetch 2.71.0 src/modules/uptime/uptime.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffDurationAppendNum } from '../../common/impl/duration';
import { ffTimeGetAge, ffTimeGetNow, ffTimeToFullStr, ffTimeToShortStr } from '../../common/impl/time';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strcpy, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectUptime, type FFUptimeResult } from '../../detection/uptime/uptime_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFUptimeOptions { moduleArgs: FFModuleArgs }

async function ffPrintUptime(ff: FF, options: FFUptimeOptions): Promise<boolean> {
	const result: FFUptimeResult = { bootTime: 0, uptime: 0 };
	const error = await ffDetectUptime(ff, result);
	const name = ffModuleDisplayName(ff, ffUptimeModuleInfo);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	let uptime = result.uptime;
	const buffer = new FFstrbuf();
	ffDurationAppendNum(ff, Math.floor((uptime + 500) / 1000), buffer);
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufPutTo(ff, buffer);
	} else {
		const milliseconds = uptime % 1000;
		uptime = Math.floor(uptime / 1000);
		const seconds = uptime % 60;
		uptime = Math.floor(uptime / 60);
		const minutes = uptime % 60;
		uptime = Math.floor(uptime / 60);
		const hours = uptime % 24;
		uptime = Math.floor(uptime / 24);
		const days = uptime;
		const age = ffTimeGetAge(ff, result.bootTime, ffTimeGetNow(ff));
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.uint(days, 'days'), FF_ARG.uint(hours, 'hours'), FF_ARG.uint(minutes, 'minutes'), FF_ARG.uint(seconds, 'seconds'),
			FF_ARG.uint(milliseconds, 'milliseconds'), FF_ARG.str(ffTimeToShortStr(ff, result.bootTime), 'boot-time'),
			FF_ARG.uint(age.years, 'years'), FF_ARG.uint(age.daysOfYear, 'days-of-year'), FF_ARG.double(age.yearsFraction, 'years-fraction'),
			FF_ARG.sb(buffer, 'formatted'),
		]);
	}
	return true;
}

function ffParseUptimeJsonObject(ff: FF, options: FFUptimeOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffUptimeModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

async function ffGenerateUptimeJsonResult(ff: FF, _options: FFUptimeOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFUptimeResult = { bootTime: 0, uptime: 0 };
	const error = await ffDetectUptime(ff, result);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_uint(doc, obj, 'uptime', result.uptime);
	yyjson_mut_obj_add_strcpy(doc, obj, 'bootTime', ffTimeToFullStr(ff, result.bootTime));
	return true;
}

export const ffUptimeModuleInfo = defineModule<FFUptimeOptions>('Uptime', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Uptime')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseUptimeJsonObject,
	printModule: ffPrintUptime,
	generateJsonResult: ffGenerateUptimeJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
