// fastfetch 2.71.0 src/modules/cursor/cursor.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufWriteTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';
import { ffStrbufAppendS, ffStrbufEqualS, ffStrbufRemoveIgnCaseEndS, ffStrbufTrimRight } from '../../common/FFstrbuf';
import { sprintf } from '../../common/libc';
import { yyjson_obj_entries, yyjson_mut_obj_add_obj, yyjson_mut_obj_add_strbuf, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectCursor, type FFCursorResult } from '../../detection/cursor/cursor_linux';

export interface FFCursorOptions { moduleArgs: FFModuleArgs }

async function ffPrintCursor(ff: FF, options: FFCursorOptions): Promise<boolean> {
	const name = ffModuleDisplayName(ff, ffCursorModuleInfo);
	const result: FFCursorResult = { error: new FFstrbuf(), theme: new FFstrbuf(), size: new FFstrbuf() };
	await ffDetectCursor(ff, result);
	if (result.error.length) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', result.error.chars);
		return false;
	}
	ffStrbufRemoveIgnCaseEndS(result.theme, 'cursors');
	ffStrbufRemoveIgnCaseEndS(result.theme, 'cursor');
	ffStrbufTrimRight(result.theme, '_');
	ffStrbufTrimRight(result.theme, '-');
	if (result.theme.length === 0) ffStrbufAppendS(result.theme, 'default');
	if (options.moduleArgs.outputFormat.length === 0) {
		ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
		ffStrbufWriteTo(ff, result.theme);
		if (result.size.length > 0 && !ffStrbufEqualS(result.size, '0')) ff.out(sprintf(' (%spx)', result.size.chars));
		ff.putchar('\n');
	} else ffPrintFormat(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [FF_ARG.sb(result.theme, 'theme'), FF_ARG.sb(result.size, 'size')]);
	return true;
}
async function ffGenerateCursorJsonResult(ff: FF, _options: FFCursorOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const result: FFCursorResult = { error: new FFstrbuf(), theme: new FFstrbuf(), size: new FFstrbuf() };
	await ffDetectCursor(ff, result);
	if (result.error.length) {
		yyjson_mut_obj_add_strbuf(doc, module, 'error', result.error);
		return false;
	}
	const obj = yyjson_mut_obj_add_obj(doc, module, 'result');
	yyjson_mut_obj_add_strbuf(doc, obj, 'theme', result.theme);
	yyjson_mut_obj_add_strbuf(doc, obj, 'size', result.size);
	return true;
}

function ffParseCursorJsonObject(ff: FF, options: FFCursorOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		ffPrintError(ff, ffModuleDisplayName(ff, ffCursorModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}
function ffGenerateCursorJsonConfig(_ff: FF, options: FFCursorOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
}

export const ffCursorModuleInfo = defineModule<FFCursorOptions>('Cursor', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Cursor')) }),
	destroyOptions: () => {},
	parseJsonObject: ffParseCursorJsonObject,
	printModule: ffPrintCursor,
	generateJsonResult: ffGenerateCursorJsonResult,
	generateJsonConfig: ffGenerateCursorJsonConfig,
});
