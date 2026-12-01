// fastfetch 2.71.0 src/modules/theme/theme.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectTheme, type FFThemeResult } from '../../detection/theme/theme_linux';

export interface FFThemeOptions { moduleArgs: FFModuleArgs }

async function ffPrintTheme(ff: FF, options: FFThemeOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffThemeModuleInfo);
	const result: FFThemeResult = { theme1: new FFstrbuf(), theme2: new FFstrbuf() };
	const error = await ffDetectTheme(ff, result);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		if (result.theme1.length) ffStrbufWriteTo(ff, result.theme1);
		if (result.theme2.length) {
			if (result.theme1.length) ff.out(', ');
			ffStrbufWriteTo(ff, result.theme2);
		}
		ff.putchar('\n');
	} else ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.sb(result.theme1, 'theme1'), FF_ARG.sb(result.theme2, 'theme2')]);
	return true;
}
async function ffGenerateThemeJsonResult(ff: FF, _options: FFThemeOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFThemeResult = { theme1: new FFstrbuf(), theme2: new FFstrbuf() };
	const error = await ffDetectTheme(ff, result);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const theme = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, theme, 'theme1', result.theme1);
	yyjson_mut_obj_add_strbuf(doc, theme, 'theme2', result.theme2);
	return true;
}

function ffParseThemeJsonObject(ff: FF, options: FFThemeOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffThemeModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateThemeJsonConfig(_ff: FF, options: FFThemeOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}

export const ffThemeModuleInfo = defineModule<FFThemeOptions>('Theme', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Theme')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseThemeJsonObject,
	printModule: ffPrintTheme,
	generateJsonResult: ffGenerateThemeJsonResult,
	generateJsonConfig: ffGenerateThemeJsonConfig,
});
