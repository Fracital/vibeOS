// fastfetch 2.71.0 src/modules/terminalsize/terminalsize.c and option.h
import type { FF } from '../../common/ff';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_str, yyjson_mut_obj_add_uint, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectTerminalSize } from '../../detection/terminalsize/terminalsize';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFTerminalSizeOptions { moduleArgs: FFModuleArgs }

async function ffPrintTerminalSize(ff: FF, options: FFTerminalSizeOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffTerminalSizeModuleInfo);
	const result = await ffDetectTerminalSize(ff, false);
	if (!result) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Failed to detect terminal size');
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ff.out(sprintf('%u columns x %u rows', result.columns, result.rows));
		if (result.width !== 0 && result.height !== 0) ff.out(sprintf(' (%upx x %upx)', result.width, result.height));
		ff.putchar('\n');
	} else {
		ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
			FF_ARG.uint16(result.rows, 'rows'), FF_ARG.uint16(result.columns, 'columns'), FF_ARG.uint16(result.width, 'width'), FF_ARG.uint16(result.height, 'height'),
		]);
	}
	return true;
}

function ffParseTerminalSizeJsonObject(ff: FF, options: FFTerminalSizeOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffTerminalSizeModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateTerminalSizeJsonConfig(_ff: FF, options: FFTerminalSizeOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}
async function ffGenerateTerminalSizeJsonResult(ff: FF, _options: FFTerminalSizeOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result = await ffDetectTerminalSize(ff, false);
	if (!result) {
		yyjson_mut_obj_add_str(doc, module, 'error', 'Failed to detect terminal size');
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_uint(doc, obj, 'columns', result.columns);
	yyjson_mut_obj_add_uint(doc, obj, 'rows', result.rows);
	yyjson_mut_obj_add_uint(doc, obj, 'width', result.width);
	yyjson_mut_obj_add_uint(doc, obj, 'height', result.height);
	return true;
}

export const ffTerminalSizeModuleInfo = defineModule<FFTerminalSizeOptions>('TerminalSize', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('TerminalSize')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseTerminalSizeJsonObject,
	printModule: ffPrintTerminalSize,
	generateJsonResult: ffGenerateTerminalSizeJsonResult,
	generateJsonConfig: ffGenerateTerminalSizeJsonConfig,
});
