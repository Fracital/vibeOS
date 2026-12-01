// fastfetch 2.71.0 src/modules/terminaltheme/terminaltheme.c and option.h
import type { FF } from '../../common/ff';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectTerminalTheme } from '../../detection/terminaltheme/terminaltheme';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFTerminalThemeOptions { moduleArgs: FFModuleArgs }

async function ffPrintTerminalTheme(ff: FF, options: FFTerminalThemeOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffTerminalThemeModuleInfo);
	const result = await ffDetectTerminalTheme(ff, false);
	if (!result) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Failed to detect terminal theme');
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ff.out(sprintf('#%02hX%02hX%02hX (FG) - #%02hX%02hX%02hX (BG) [%s]\n', result.fg.r, result.fg.g, result.fg.b, result.bg.r, result.bg.g, result.bg.b, result.bg.dark ? 'Dark' : 'Light'));
	} else {
		const fgType = result.fg.dark ? 'Dark' : 'Light';
		const bgType = result.bg.dark ? 'Dark' : 'Light';
		// snprintf into char[32]
		const fg = sprintf('#%02hX%02hX%02hX', result.fg.r, result.fg.g, result.fg.b).slice(0, 31);
		const bg = sprintf('#%02hX%02hX%02hX', result.bg.r, result.bg.g, result.bg.b).slice(0, 31);
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.str(fg, 'fg-color'), FF_ARG.str(fgType, 'fg-type'), FF_ARG.str(bg, 'bg-color'), FF_ARG.str(bgType, 'bg-type'),
		]);
	}
	return true;
}

function ffParseTerminalThemeJsonObject(ff: FF, options: FFTerminalThemeOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffTerminalThemeModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateTerminalThemeJsonConfig(_ff: FF, options: FFTerminalThemeOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}
async function ffGenerateTerminalThemeJsonResult(ff: FF, _options: FFTerminalThemeOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = await ffDetectTerminalTheme(ff, false);
	if (!result) {
		yyjson_mut_obj_add_str(doc, module, 'error', 'Failed to detect terminal theme');
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	const fg = yyjson_mut_obj_add_obj(doc, obj, 'fg');
	yyjson_mut_obj_add_uint(doc, fg, 'r', result.fg.r);
	yyjson_mut_obj_add_uint(doc, fg, 'g', result.fg.g);
	yyjson_mut_obj_add_uint(doc, fg, 'b', result.fg.b);
	yyjson_mut_obj_add_bool(doc, fg, 'dark', result.fg.dark);
	const bg = yyjson_mut_obj_add_obj(doc, obj, 'bg');
	yyjson_mut_obj_add_uint(doc, bg, 'r', result.bg.r);
	yyjson_mut_obj_add_uint(doc, bg, 'g', result.bg.g);
	yyjson_mut_obj_add_uint(doc, bg, 'b', result.bg.b);
	yyjson_mut_obj_add_bool(doc, bg, 'dark', result.bg.dark);
	return true;
}

export const ffTerminalThemeModuleInfo = defineModule<FFTerminalThemeOptions>('TerminalTheme', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('TerminalTheme')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseTerminalThemeJsonObject,
	printModule: ffPrintTerminalTheme,
	generateJsonResult: ffGenerateTerminalThemeJsonResult,
	generateJsonConfig: ffGenerateTerminalThemeJsonConfig,
});
