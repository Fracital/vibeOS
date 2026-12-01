// fastfetch 2.71.0 src/modules/terminalfont/terminalfont.c and option.h
import type { FF } from '../../common/ff';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { yyjson_obj_entries, yyjson_mut_arr_add_strbuf, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectTerminalFont, ffTerminalFontResultInit } from '../../detection/terminalfont/terminalfont';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFTerminalFontOptions { moduleArgs: FFModuleArgs }

async function ffPrintTerminalFont(ff: FF, options: FFTerminalFontOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffTerminalFontModuleInfo);
	const terminalFont = ffTerminalFontResultInit();
	if (!(await ffDetectTerminalFont(ff, terminalFont))) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', terminalFont.error.chars);
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufWriteTo(ff, terminalFont.font.pretty);
		if (terminalFont.fallback.pretty.length) {
			ff.out(' / ');
			ffStrbufWriteTo(ff, terminalFont.fallback.pretty);
		}
		ff.putchar('\n');
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(terminalFont.font.pretty, 'combined'), FF_ARG.sb(terminalFont.font.name, 'name'), FF_ARG.sb(terminalFont.font.size, 'size'), FF_ARG.list(terminalFont.font.styles, 'styles'),
		]);
	}
	return true;
}

function ffParseTerminalFontJsonObject(ff: FF, options: FFTerminalFontOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffTerminalFontModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateTerminalFontJsonConfig(_ff: FF, options: FFTerminalFontOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}
async function ffGenerateTerminalFontJsonResult(ff: FF, _options: FFTerminalFontOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = ffTerminalFontResultInit();
	if (!(await ffDetectTerminalFont(ff, result))) {
		yyjson_mut_obj_add_strbuf(doc, module, 'error', result.error);
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	for (const [key, f] of [['font', result.font], ['fallback', result.fallback]] as const) {
		const font = yyjson_mut_obj_add_obj(doc, obj, key);
		yyjson_mut_obj_add_strbuf(doc, font, 'name', f.name);
		yyjson_mut_obj_add_strbuf(doc, font, 'size', f.size);
		const styles = yyjson_mut_obj_add_arr(doc, font, 'styles');
		for (const style of f.styles) yyjson_mut_arr_add_strbuf(doc, styles, style);
		yyjson_mut_obj_add_strbuf(doc, font, 'pretty', f.pretty);
	}
	return true;
}

export const ffTerminalFontModuleInfo = defineModule<FFTerminalFontOptions>('TerminalFont', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('TerminalFont')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseTerminalFontJsonObject,
	printModule: ffPrintTerminalFont,
	generateJsonResult: ffGenerateTerminalFontJsonResult,
	generateJsonConfig: ffGenerateTerminalFontJsonConfig,
});
