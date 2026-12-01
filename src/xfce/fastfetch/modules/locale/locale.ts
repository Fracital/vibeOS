// fastfetch 2.71.0 src/modules/locale/locale.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { yyjson_obj_entries, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectLocale } from '../../detection/locale/locale';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFLocaleOptions { moduleArgs: FFModuleArgs }

async function ffPrintLocale(ff: FF, options: FFLocaleOptions): Promise<boolean> {
	const locale = new FFstrbuf();
	const error = await ffDetectLocale(ff, locale);
	const name = ffModuleDisplayName(ff, ffLocaleModuleInfo);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufPutTo(ff, locale);
	} else ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.sb(locale, 'result')]);
	return true;
}

function ffParseLocaleJsonObject(ff: FF, options: FFLocaleOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffLocaleModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

async function ffGenerateLocaleJsonResult(ff: FF, _options: FFLocaleOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const locale = new FFstrbuf();
	const error = await ffDetectLocale(ff, locale);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	if (locale.length === 0) {
		yyjson_mut_obj_add_str(doc, module, 'error', 'No locale found');
		return false;
	}
	yyjson_mut_obj_add_strbuf(doc, module, 'result', locale);
	return true;
}

export const ffLocaleModuleInfo = defineModule<FFLocaleOptions>('Locale', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Locale')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseLocaleJsonObject,
	printModule: ffPrintLocale,
	generateJsonResult: ffGenerateLocaleJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
