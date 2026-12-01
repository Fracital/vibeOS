// fastfetch 2.71.0 src/modules/icons/icons.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectIcons, type FFIconsResult } from '../../detection/icons/icons_linux';

export interface FFIconsOptions { moduleArgs: FFModuleArgs }

async function ffPrintIcons(ff: FF, options: FFIconsOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffIconsModuleInfo);
	const result: FFIconsResult = { icons1: new FFstrbuf(), icons2: new FFstrbuf() };
	const error = await ffDetectIcons(ff, result);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		if (result.icons1.length) ffStrbufWriteTo(ff, result.icons1);
		if (result.icons2.length) {
			if (result.icons1.length) ff.out(', ');
			ffStrbufWriteTo(ff, result.icons2);
		}
		ff.putchar('\n');
	} else ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.sb(result.icons1, 'icons1'), FF_ARG.sb(result.icons2, 'icons2')]);
	return true;
}
async function ffGenerateIconsJsonResult(ff: FF, _options: FFIconsOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFIconsResult = { icons1: new FFstrbuf(), icons2: new FFstrbuf() };
	const error = await ffDetectIcons(ff, result);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const icons = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, icons, 'icons1', result.icons1);
	yyjson_mut_obj_add_strbuf(doc, icons, 'icons2', result.icons2);
	return true;
}

function ffParseIconsJsonObject(ff: FF, options: FFIconsOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffIconsModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateIconsJsonConfig(_ff: FF, options: FFIconsOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}

export const ffIconsModuleInfo = defineModule<FFIconsOptions>('Icons', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Icons')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseIconsJsonObject,
	printModule: ffPrintIcons,
	generateJsonResult: ffGenerateIconsJsonResult,
	generateJsonConfig: ffGenerateIconsJsonConfig,
});
