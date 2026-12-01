// fastfetch 2.71.0 src/modules/wmtheme/wmtheme.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { yyjson_obj_entries, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectWmTheme } from '../../detection/wmtheme/wmtheme_linux';

export interface FFWMThemeOptions { moduleArgs: FFModuleArgs }

async function ffPrintWMTheme(ff: FF, options: FFWMThemeOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffWMThemeModuleInfo);
	const themeOrError = new FFstrbuf();
	if (!(await ffDetectWmTheme(ff, themeOrError))) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', themeOrError.chars);
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufPutTo(ff, themeOrError);
	} else ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.sb(themeOrError, 'result')]);
	return true;
}
async function ffGenerateWMThemeJsonResult(ff: FF, _options: FFWMThemeOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const themeOrError = new FFstrbuf();
	if (!(await ffDetectWmTheme(ff, themeOrError))) {
		yyjson_mut_obj_add_strbuf(doc, module, 'error', themeOrError);
		return false;
	}
	yyjson_mut_obj_add_strbuf(doc, module, 'result', themeOrError);
	return true;
}

function ffParseWMThemeJsonObject(ff: FF, options: FFWMThemeOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffWMThemeModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateWMThemeJsonConfig(_ff: FF, options: FFWMThemeOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}

export const ffWMThemeModuleInfo = defineModule<FFWMThemeOptions>('WMTheme', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('WMTheme')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseWMThemeJsonObject,
	printModule: ffPrintWMTheme,
	generateJsonResult: ffGenerateWMThemeJsonResult,
	generateJsonConfig: ffGenerateWMThemeJsonConfig,
});
