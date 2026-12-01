// fastfetch 2.71.0 src/modules/datetime/datetime.c and option.h
import type { FF } from '../../common/ff';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffTimeGetNow, ffTimeToFullStr } from '../../common/impl/time';
import { localtime, strftime, type Tm } from '../../common/libcTime';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { yyjson_obj_entries, yyjson_mut_obj_add_strcpy, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFDateTimeOptions { moduleArgs: FFModuleArgs }

// strftime into char[FASTFETCH_STRBUF_DEFAULT_ALLOC] (32): 0 and an empty
// string when the result does not fit with its NUL
const sf = (fmt: string, tm: Tm, size = 32): string => { const s = strftime(fmt, tm); return s.length < size ? s : ''; };

function printDateTimeFormat(ff: FF, tm: Tm, moduleArgs: FFModuleArgs): void {
	const year = (tm.tm_year + 1900) & 0xffff;
	const hour = tm.tm_hour & 0xff;
	ffPrintFormat(ff, ffModuleDisplayName(ff, ffDateTimeModuleInfo), 0, moduleArgs, FF_PRINT_TYPE_DEFAULT, [
		FF_ARG.uint16(year, 'year'),
		FF_ARG.uint8(year % 100, 'year-short'),
		FF_ARG.uint8(tm.tm_mon + 1, 'month'),
		FF_ARG.str(sf('%m', tm), 'month-pretty'),
		FF_ARG.str(sf('%B', tm), 'month-name'),
		FF_ARG.str(sf('%b', tm), 'month-name-short'),
		FF_ARG.uint8(Math.trunc(tm.tm_yday / 7) + 1, 'week'),
		FF_ARG.str(sf('%A', tm), 'weekday'),
		FF_ARG.str(sf('%a', tm), 'weekday-short'),
		FF_ARG.uint16(tm.tm_yday + 1, 'day-in-year'),
		FF_ARG.uint8(tm.tm_mday, 'day-in-month'),
		FF_ARG.uint8(tm.tm_wday === 0 ? 7 : tm.tm_wday, 'day-in-week'),
		FF_ARG.uint8(hour, 'hour'),
		FF_ARG.str(sf('%H', tm), 'hour-pretty'),
		FF_ARG.uint8(hour % 12 || 12, 'hour-12'),
		FF_ARG.str(sf('%I', tm), 'hour-12-pretty'),
		FF_ARG.uint8(tm.tm_min, 'minute'),
		FF_ARG.str(sf('%M', tm), 'minute-pretty'),
		FF_ARG.uint8(tm.tm_sec, 'second'),
		FF_ARG.str(sf('%S', tm), 'second-pretty'),
		FF_ARG.str(sf('%z', tm), 'offset-from-utc'),
		FF_ARG.str(sf('%Z', tm), 'timezone-name'),
		FF_ARG.str(sf('%d', tm), 'day-pretty'),
		FF_ARG.str(sf('%p', tm), 'am-pm'),
	]);
}

async function ffPrintDateTime(ff: FF, options: FFDateTimeOptions): Promise<boolean> {
	const msNow = ffTimeGetNow(ff);
	const sNow = Math.floor(msNow / 1000);
	const tm = localtime(ff, sNow);
	if (options.moduleArgs.outputFormat.length > 0) {
		printDateTimeFormat(ff, tm, options.moduleArgs);
		return true;
	}
	// char buffer[32]
	const buffer = sf('%F %T', tm);
	const name = ffModuleDisplayName(ff, ffDateTimeModuleInfo);
	if (buffer.length === 0) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'strftime() failed');
		return false;
	}
	ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
	ff.out(buffer + '\n');
	return true;
}

function ffParseDateTimeJsonObject(ff: FF, options: FFDateTimeOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffDateTimeModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

async function ffGenerateDateTimeJsonResult(ff: FF, _options: FFDateTimeOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	yyjson_mut_obj_add_strcpy(doc, module, 'result', ffTimeToFullStr(ff, ffTimeGetNow(ff)));
	return true;
}

export const ffDateTimeModuleInfo = defineModule<FFDateTimeOptions>('DateTime', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('DateTime')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseDateTimeJsonObject,
	printModule: ffPrintDateTime,
	generateJsonResult: ffGenerateDateTimeJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
