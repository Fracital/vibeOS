// fastfetch 2.71.0 src/modules/custom/custom.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufSetStatic } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { ffParseFormatString } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { yyjson_obj_entries, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_strcpy, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFCustomOptions { moduleArgs: FFModuleArgs }

async function ffPrintCustom(ff: FF, options: FFCustomOptions): Promise<boolean> {
	ffPrintFormat(ff, ffModuleDisplayName(ff, ffCustomModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, []);
	return true;
}

async function ffGenerateCustomJsonResult(ff: FF, options: FFCustomOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = new FFstrbuf();
	if (!ffParseFormatString(ff, result, options.moduleArgs.outputFormat, [])) {
		yyjson_mut_obj_add_strcpy(doc, module, 'error', result.chars);
		return false;
	}
	yyjson_mut_obj_add_strbuf(doc, module, 'result', result);
	return true;
}

function ffParseCustomJsonObject(ff: FF, options: FFCustomOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffCustomModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffInitCustomOptions(): FFCustomOptions {
	const moduleArgs = ffOptionInitModuleArg(ffModuleIcon('Custom'));
	ffStrbufSetStatic(moduleArgs.key, ' ');
	return { moduleArgs };
}

export const ffCustomModuleInfo = defineModule<FFCustomOptions>('Custom', {
	initOptions: ffInitCustomOptions,
	destroyOptions: () => {},
	parseJsonObject: ffParseCustomJsonObject,
	printModule: ffPrintCustom,
	generateJsonResult: ffGenerateCustomJsonResult,
	generateJsonConfig: (_ff, options, doc, module) => ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs),
});
