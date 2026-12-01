// fastfetch 2.71.0 src/modules/font/font.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { yyjson_obj_entries, yyjson_mut_arr_add_strbuf, yyjson_mut_obj_add_arr, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectFont, FF_DETECT_FONT_NUM_FONTS, type FFFontResult } from '../../detection/font/font_linux';

export interface FFFontOptions { moduleArgs: FFModuleArgs }

const fontResultInit = (): FFFontResult => ({ fonts: Array.from({ length: FF_DETECT_FONT_NUM_FONTS }, () => new FFstrbuf()), display: new FFstrbuf() });

async function ffPrintFont(ff: FF, options: FFFontOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffFontModuleInfo);
	const font = fontResultInit();
	const error = await ffDetectFont(ff, font);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufPutTo(ff, font.display);
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.sb(font.fonts[0], 'font1'), FF_ARG.sb(font.fonts[1], 'font2'), FF_ARG.sb(font.fonts[2], 'font3'), FF_ARG.sb(font.fonts[3], 'font4'), FF_ARG.sb(font.display, 'combined'),
		]);
	}
	return true;
}
async function ffGenerateFontJsonResult(ff: FF, _options: FFFontOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const font = fontResultInit();
	const error = await ffDetectFont(ff, font);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'display', font.display);
	const fontsArr = yyjson_mut_obj_add_arr(doc, obj, 'fonts');
	for (let i = 0; i < FF_DETECT_FONT_NUM_FONTS; ++i) yyjson_mut_arr_add_strbuf(doc, fontsArr, font.fonts[i]);
	return true;
}

function ffParseFontJsonObject(ff: FF, options: FFFontOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffFontModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateFontJsonConfig(_ff: FF, options: FFFontOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}

export const ffFontModuleInfo = defineModule<FFFontOptions>('Font', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Font')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseFontJsonObject,
	printModule: ffPrintFont,
	generateJsonResult: ffGenerateFontJsonResult,
	generateJsonConfig: ffGenerateFontJsonConfig,
});
